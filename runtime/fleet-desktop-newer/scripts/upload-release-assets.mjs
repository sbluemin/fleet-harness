import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

/**
 * Verifies a packaged Fleet Desktop (Tauri) release set against its update feed
 * (version, filenames, and SHA-512 / optional SHA-256 & size) before uploading to GitHub Releases.
 * Runs without workspace dependencies so it works on any release runner.
 */
export const PLATFORMS = {
  mac: {
    metadata: "latest-fleet-desktop-mac.yml",
    installers: ["mac-arm64.dmg", "mac-arm64.zip"],
    primaryInstaller: "mac-arm64.zip",
  },
  win: {
    metadata: "latest-fleet-desktop.yml",
    installers: ["win-x64.exe"],
    primaryInstaller: "win-x64.exe",
  },
};

const RELEASE_WAIT_MS = 10 * 60_000;
const RELEASE_POLL_MS = 5_000;
const execFileAsync = promisify(execFile);

export function parseFeedMetadata(raw) {
  const lines = String(raw).replace(/^\uFEFF/, "").split(/\r?\n/);
  let version = null;
  let topPath = null;
  let topSha512 = null;
  const files = new Map();
  let inFiles = false;
  let current = null;

  const commitCurrent = () => {
    if (!current) return;
    if (files.has(current.url)) {
      throw new Error(`Duplicate file entry in update feed: ${current.url}`);
    }
    files.set(current.url, current);
    current = null;
  };

  for (const line of lines) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (!/^\s/.test(line)) {
      commitCurrent();
      inFiles = false;
      const topMatch = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
      if (!topMatch) continue;
      const key = topMatch[1];
      const value = unquote(topMatch[2]);
      if (key === "files") {
        inFiles = true;
      } else if (key === "version") {
        version = value;
      } else if (key === "path") {
        topPath = value;
      } else if (key === "sha512") {
        topSha512 = value;
      }
      continue;
    }

    if (!inFiles) continue;
    const itemMatch = /^\s*-\s*url:\s*(.+)$/.exec(line);
    if (itemMatch) {
      commitCurrent();
      current = { url: unquote(itemMatch[1]), sha512: null, sha256: null, size: null };
      continue;
    }
    if (current) {
      const fieldMatch = /^\s+([A-Za-z0-9_-]+):\s*(.+)$/.exec(line);
      if (!fieldMatch) continue;
      const [, field, rawValue] = fieldMatch;
      const value = unquote(rawValue);
      if (field === "sha512") current.sha512 = value;
      else if (field === "sha256") current.sha256 = value;
      else if (field === "size") current.size = Number(value);
    }
  }
  commitCurrent();

  return { version, path: topPath, sha512: topSha512, files };
}

function unquote(value) {
  const trimmed = String(value ?? "").trim();
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith("\"") && trimmed.endsWith("\""))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export async function verifyReleaseAssets({ platform: platformName, version, dir }) {
  const platform = PLATFORMS[platformName];
  if (!platform) throw new Error(`Unsupported platform: ${platformName}`);
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
    throw new Error(`Invalid version: ${version ?? "(none)"}`);
  }

  const directory = resolve(dir);
  const metadataPath = join(directory, platform.metadata);
  const metadataRaw = await readFile(metadataPath, "utf8");
  const parsed = parseFeedMetadata(metadataRaw);

  if (parsed.version !== version) {
    throw new Error(`${platform.metadata} declares version ${parsed.version ?? "(none)"}, expected ${version}`);
  }

  const expectedInstallers = platform.installers.map((suffix) => `Fleet-Desktop-${version}-${suffix}`);
  if (parsed.files.size !== expectedInstallers.length) {
    throw new Error(`${platform.metadata} lists ${parsed.files.size} installers, expected ${expectedInstallers.length}`);
  }

  const actualSha512ByName = new Map();
  for (const name of expectedInstallers) {
    const entry = parsed.files.get(name);
    if (!entry) {
      throw new Error(`${platform.metadata} is missing expected installer entry: ${name}`);
    }
    if (!entry.sha512) {
      throw new Error(`${platform.metadata} is missing sha512 for ${name}`);
    }
    const filePath = join(directory, name);
    await access(filePath);
    const actualSha512 = await digestFile(filePath, "sha512", "base64");
    if (actualSha512 !== entry.sha512) {
      throw new Error(`${name} does not match the sha512 in ${platform.metadata}`);
    }
    actualSha512ByName.set(name, actualSha512);
    if (entry.sha256) {
      const actualSha256 = await digestFile(filePath, "sha256", "hex");
      if (actualSha256.toLowerCase() !== entry.sha256.toLowerCase()) {
        throw new Error(`${name} does not match the sha256 in ${platform.metadata}`);
      }
    }
    if (entry.size !== null) {
      const info = await stat(filePath);
      if (!Number.isSafeInteger(entry.size) || info.size !== entry.size) {
        throw new Error(`${name} size (${info.size}) does not match size (${entry.size}) in ${platform.metadata}`);
      }
    }
  }

  const primaryName = `Fleet-Desktop-${version}-${platform.primaryInstaller}`;
  if (parsed.path !== null && parsed.path !== primaryName) {
    throw new Error(`${platform.metadata} declares path ${parsed.path}, expected ${primaryName}`);
  }
  if (parsed.sha512 !== null && parsed.sha512 !== actualSha512ByName.get(primaryName)) {
    throw new Error(`${platform.metadata} top-level sha512 does not match ${primaryName}`);
  }

  return [...expectedInstallers.map((name) => join(directory, name)), metadataPath];
}

async function digestFile(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  await pipeline(createReadStream(file), hash);
  return hash.digest(encoding);
}

async function waitForRelease(tag) {
  const deadline = Date.now() + RELEASE_WAIT_MS;
  for (;;) {
    try {
      return JSON.parse((await execFileAsync("gh", ["release", "view", tag, "--json", "isDraft,assets"])).stdout);
    } catch (error) {
      if (Date.now() >= deadline) {
        throw new Error(`GitHub Release ${tag} did not appear within ${RELEASE_WAIT_MS / 60_000} minutes`, { cause: error });
      }
    }
    await new Promise((wake) => setTimeout(wake, RELEASE_POLL_MS));
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      platform: { type: "string" },
      version: { type: "string" },
      tag: { type: "string" },
      dir: { type: "string" },
    },
  });
  if (!PLATFORMS[values.platform] || !values.version || !values.tag || !values.dir) {
    throw new Error(
      "Usage: node upload-release-assets.mjs --platform <mac|win> --version <x.y.z> --tag <vX.Y.Z> --dir <release directory>",
    );
  }

  const files = await verifyReleaseAssets({
    platform: values.platform,
    version: values.version,
    dir: values.dir,
  });
  const release = await waitForRelease(values.tag);
  const feed = PLATFORMS[values.platform].metadata;
  // People may be updating from a published set. A rebuilt installer has other bytes, so a complete set stays as it is.
  if (!release.isDraft && release.assets.some((asset) => asset.name === feed)) {
    console.log(`${values.tag} is published and already has ${feed}; keeping its assets`);
    return;
  }
  // The feed goes last: on a published release it must never name an installer that is not there yet.
  const installers = files.filter((file) => basename(file) !== feed);
  await execFileAsync("gh", ["release", "upload", values.tag, ...installers, "--clobber"]);
  await execFileAsync("gh", ["release", "upload", values.tag, ...files.filter((file) => basename(file) === feed), "--clobber"]);
  console.log(`uploaded ${files.length} Fleet Desktop (${values.platform}) assets to ${values.tag}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
