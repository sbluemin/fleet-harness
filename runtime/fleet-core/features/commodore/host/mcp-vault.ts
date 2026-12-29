import { CONSOLE_DATA_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { platform } from "node:process";

const KEYCHAIN_SERVICE = "com.dotobokuri.fleet.mcp";
const IV_BYTES = 12;
const TAG_BYTES = 16;

class VaultError extends Error {
  constructor(readonly code: "mcp_vault_unavailable" | "mcp_vault_corrupt" = "mcp_vault_unavailable") {
    super(code);
  }
}

// Keep secrets out of argv. Never propagate the child's output, command or OS errors.
function run(command: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { windowsHide: true, timeout: 15_000, maxBuffer: 8192 }, (error, stdout) => {
      if (error) reject(new VaultError());
      else resolve(stdout.trim());
    });
    child.stdin?.on("error", () => reject(new VaultError()));
    child.stdin?.end(input);
  });
}

async function keychain(account: string, create?: Buffer): Promise<Buffer> {
  const login = path.join(userInfo().homedir, "Library/Keychains/login.keychain-db");
  // security -i parses its own command language. Only interpolate hex and a quoted, single-line path.
  if (/["\\\r\n]/.test(login)) throw new VaultError();
  const item = ["-s", KEYCHAIN_SERVICE, "-a", account];
  if (create) {
    await run("/usr/bin/security", ["-i"], `add-generic-password ${item.join(" ")} -w ${create.toString("hex")} "${login}"\n`);
  }
  const result = await run("/usr/bin/security", ["find-generic-password", ...item, "-w", login]);
  if (!/^[0-9a-f]{64}$/.test(result)) throw new VaultError();
  return Buffer.from(result, "hex");
}

async function dpapi(action: "Protect" | "Unprotect", bytes: Buffer): Promise<Buffer> {
  const command = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
    $result = [Security.Cryptography.ProtectedData]::${action}($data, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Out.Write([Convert]::ToBase64String($result))
  `;
  const result = await run(command, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], bytes.toString("base64"));
  return Buffer.from(result, "base64");
}

function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function checkPrivate(stat: fs.Stats, mode: number): void {
  if (platform !== "win32" && (stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== mode)) throw new VaultError();
}

function exists(file: string): boolean {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile()) throw new VaultError();
  checkPrivate(stat, 0o600);
  return true;
}

// Publish only complete files. A competing first writer must never replace a published key.
function publish(file: string, bytes: Buffer, exclusive = false): void {
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      checkPrivate(fs.fstatSync(fd), 0o600);
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (exclusive) fs.linkSync(temp, file);
    else fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

async function loadKey(dir: string, create: boolean): Promise<Buffer> {
  const file = path.join(dir, "key");
  if (!exists(file)) {
    if (!create || fs.readdirSync(dir).some(name => name.endsWith(".sealed"))) throw new VaultError();
    const key = randomBytes(32);
    const fingerprint = digest(key);
    let data: Buffer;
    if (platform === "darwin") {
      if (!(await keychain(fingerprint, key)).equals(key)) throw new VaultError();
      data = Buffer.alloc(0);
    } else if (platform === "win32") {
      data = await dpapi("Protect", key);
      if (data.length <= 32 || !(await dpapi("Unprotect", data)).equals(key)) throw new VaultError();
    } else if (platform === "linux") {
      data = key;
    } else {
      throw new VaultError();
    }
    try {
      publish(file, Buffer.concat([Buffer.from(fingerprint, "hex"), data]), true);
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !exists(file)) throw error;
    }
  }

  // The fingerprint doubles as the Keychain account. Check it on writes too, before rotating a token.
  const stored = fs.readFileSync(file);
  if (stored.length < 32) throw new VaultError();
  const fingerprint = stored.subarray(0, 32).toString("hex");
  const data = stored.subarray(32);
  let key: Buffer;
  if (platform === "darwin" && !data.length) key = await keychain(fingerprint);
  else if (platform === "win32" && data.length > 32) key = await dpapi("Unprotect", data);
  else if (platform === "linux") key = data;
  else throw new VaultError();
  if (key.length !== 32 || digest(key) !== fingerprint) throw new VaultError();
  return key;
}

function seal(key: Buffer, id: string, value: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function unseal(key: Buffer, id: string, bytes: Buffer): string {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    throw new VaultError("mcp_vault_corrupt");
  }
}

export function createMcpVault(root: string, location = path.join(root, CONSOLE_DATA_DIRECTORIES.mcpVault)) {
  const base = path.resolve(root);
  const dir = path.resolve(location);
  // One Console owns this slot. Serialize first use and rotations, but never cache an unlocked key.
  let pending = Promise.resolve();
  function access<T>(id: string, operation: (file: string) => Promise<T>): Promise<T> {
    const result = pending.then(async () => {
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const stat = fs.lstatSync(dir);
        if (!stat.isDirectory() || fs.realpathSync(dir) !== path.join(fs.realpathSync(base), path.relative(base, dir))) throw new VaultError();
        checkPrivate(stat, 0o700);
        return await operation(path.join(dir, digest(id) + ".sealed"));
      } catch (error) {
        throw error instanceof VaultError ? error : new VaultError();
      }
    });
    pending = result.then(() => {}, () => {});
    return result;
  }

  return {
    read: (id: string) => access(id, async file => {
      if (!exists(file)) return null;
      return unseal(await loadKey(dir, false), id, fs.readFileSync(file));
    }),
    write: (id: string, value: string) => access(id, async file => {
      const key = await loadKey(dir, true);
      publish(file, seal(key, id, value));
    }),
    remove: (id: string) => access(id, async file => {
      if (exists(file)) fs.unlinkSync(file);
    }),
  };
}
