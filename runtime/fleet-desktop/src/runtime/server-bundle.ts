import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { createConsoleInstallerEnvironment } from "./console-installer.js";

/** Platform packages of the Agent SDK. npm gets an empty stand-in, so it never downloads the 300 MB it would then delete. */
const CLAUDE_EXECUTABLES = ["linux-x64", "linux-x64-musl", "linux-arm64", "linux-arm64-musl"].map((platform) => `@anthropic-ai/claude-agent-sdk-${platform}`);
const BUNDLE_FILE = /^server-(?:x64|arm64)-[0-9a-f]{64}\.tgz$/u;

export interface ServerBundleOptions {
  /** A verified package tarball. */
  readonly tarball: string;
  readonly arch: "x64" | "arm64";
  /** Where finished bundles are kept: a second server of the same architecture gets the same file. */
  readonly directory: string;
  /** The Node this Desktop manages and its npm. */
  readonly node: string;
  readonly npmCli: string;
  readonly tar?: string;
}

/** The npm that ships with a Node executable. */
export function npmCliBeside(node: string): string {
  const directory = path.dirname(node);
  return process.platform === "win32" ? path.join(directory, "node_modules", "npm", "bin", "npm-cli.js") : path.join(directory, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
}

/**
 * Resolves the package's dependencies here for a Linux server and packs the finished tree, so the server needs neither
 * npm nor a way to reach the registry. The Claude executable the Agent SDK carries (over 300 MB) is left out: Console
 * always runs the `claude` installed on the server, and says so when there is none.
 */
export async function createServerBundle(options: ServerBundleOptions): Promise<string> {
  const run = promisify(execFile);
  const tar = options.tar ?? (process.platform === "win32" ? path.join(process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\Windows", "System32", "tar.exe") : "tar");
  await fs.promises.mkdir(options.directory, { recursive: true, mode: 0o700 });
  const bundle = path.join(options.directory, `server-${options.arch}-${createHash("sha256").update(await fs.promises.readFile(options.tarball)).digest("hex")}.tgz`);
  if (await fs.promises.stat(bundle).then((found) => found.size > 0, () => false)) return bundle;
  const work = await fs.promises.mkdtemp(path.join(options.directory, "bundle-"));
  try {
    const userConfig = path.join(work, ".npmrc");
    const globalConfig = path.join(work, ".npmrc-global");
    await Promise.all([fs.promises.writeFile(userConfig, ""), fs.promises.writeFile(globalConfig, ""), fs.promises.mkdir(path.join(work, "skipped"))]);
    await fs.promises.writeFile(path.join(work, "skipped", "package.json"), '{"name":"skipped","version":"0.0.0"}\n');
    await fs.promises.writeFile(path.join(work, "package.json"), `${JSON.stringify({ private: true, overrides: Object.fromEntries(CLAUDE_EXECUTABLES.map((name) => [name, "file:./skipped"])) })}\n`);
    const env = createConsoleInstallerEnvironment(process.env, userConfig, globalConfig, path.dirname(options.node));
    await run(options.node, [options.npmCli, "install", "--prefix", work, "--global=false", "--force=false", "--package-lock=false", "--ignore-scripts", "--omit=dev",
      "--os=linux", `--cpu=${options.arch}`, "--libc=glibc", "--no-audit", "--no-fund", "--loglevel=error", options.tarball], { env, cwd: work, windowsHide: true, timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024 });
    const scope = path.join(work, "node_modules", "@anthropic-ai");
    for (const entry of await fs.promises.readdir(scope).catch((): string[] => [])) {
      if (entry.startsWith("claude-agent-sdk-")) await fs.promises.rm(path.join(scope, entry), { recursive: true, force: true });
    }
    const partial = path.join(work, "bundle.tgz");
    // bsdtar on macOS otherwise adds its own metadata, which GNU tar on the server reports file by file.
    const portable = process.platform === "darwin" ? ["--no-mac-metadata", "--no-xattrs"] : [];
    await run(tar, [...portable, "-czf", partial, "-C", work, "node_modules"], { env: { ...process.env, COPYFILE_DISABLE: "1" }, windowsHide: true, timeout: 5 * 60_000, maxBuffer: 8 * 1024 * 1024 });
    for (const entry of await fs.promises.readdir(options.directory)) {
      // One version per architecture is enough; an older one is only needed again after a downgrade, which never happens.
      if (BUNDLE_FILE.test(entry) && entry.startsWith(`server-${options.arch}-`)) await fs.promises.rm(path.join(options.directory, entry), { force: true });
    }
    await fs.promises.rename(partial, bundle);
    return bundle;
  } finally {
    await fs.promises.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}
