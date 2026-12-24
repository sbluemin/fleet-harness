import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs, promisify } from "node:util";

/**
 * 검증을 마친 설치본 한 벌을 GitHub Release에 올린다. 설치본을 어느 잡이 언제 만들었는지는 보지 않고,
 * 폴더에 있는 파일이 요청한 버전의 것이고 갱신 메타데이터와 바이트까지 맞는지만 본다.
 * 그래서 의존성 설치 없이 어느 러너에서나 돈다.
 */
const PLATFORMS = {
  mac: { metadata: "latest-mac.yml", installers: ["mac-arm64.dmg", "mac-arm64.zip"], blockmap: true },
  win: { metadata: "latest.yml", installers: ["win-x64.exe"], blockmap: false },
};
// 설치본 빌드는 릴리스 커밋과 동시에 시작하므로 초안이 아직 없을 수 있다. 보통은 몇 분 먼저 만들어져 있다.
const RELEASE_WAIT_MS = 10 * 60_000;
const RELEASE_POLL_MS = 5_000;

const execFileAsync = promisify(execFile);
const { values } = parseArgs({
  options: {
    platform: { type: "string" },
    version: { type: "string" },
    tag: { type: "string" },
    dir: { type: "string" },
    "keep-existing": { type: "boolean", default: false },
  },
});
const platform = PLATFORMS[values.platform];
if (!platform || !values.version || !values.tag || !values.dir) {
  throw new Error("Usage: node upload-release-assets.mjs --platform <mac|win> --version <x.y.z> --tag <vX.Y.Z> --dir <release directory> [--keep-existing]");
}

const directory = resolve(values.dir);
const files = await verifiedFiles();
await waitForRelease(values.tag);
await execFileAsync("gh", ["release", "upload", values.tag, ...files, ...(values["keep-existing"] ? [] : ["--clobber"])]);
console.log(`uploaded ${files.length} ${values.platform} assets to ${values.tag}`);

/** 갱신 메타데이터의 해시와 다른 설치본을 올리면 설치된 셸의 갱신이 무결성 검사에서 막힌다. */
async function verifiedFiles() {
  const metadataPath = join(directory, platform.metadata);
  const metadata = await readFile(metadataPath, "utf8");
  const declaredVersion = /^version:\s*(\S+)\s*$/m.exec(metadata)?.[1];
  if (declaredVersion !== values.version) throw new Error(`${platform.metadata} declares version ${declaredVersion ?? "(none)"}, expected ${values.version}`);
  const declared = new Map(Array.from(metadata.matchAll(/^\s*-\s*url:\s*(\S+)\s*\n\s*sha512:\s*(\S+)\s*$/gm), (match) => [match[1], match[2]]));
  const installers = platform.installers.map((suffix) => `Fleet-Console-${values.version}-${suffix}`);
  if (declared.size !== installers.length) throw new Error(`${platform.metadata} lists ${declared.size} installers, expected ${installers.length}`);
  for (const name of installers) {
    if (await sha512(join(directory, name)) !== declared.get(name)) throw new Error(`${name} does not match the sha512 in ${platform.metadata}`);
  }
  const names = [...installers, ...(platform.blockmap ? installers.map((name) => `${name}.blockmap`) : []), platform.metadata];
  const paths = names.map((name) => join(directory, name));
  for (const file of paths) await access(file);
  return paths;
}

async function sha512(file) {
  const hash = createHash("sha512");
  await pipeline(createReadStream(file), hash);
  return hash.digest("base64");
}

async function waitForRelease(tag) {
  const deadline = Date.now() + RELEASE_WAIT_MS;
  for (;;) {
    try {
      await execFileAsync("gh", ["release", "view", tag, "--json", "tagName"]);
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw new Error(`GitHub Release ${tag} did not appear within ${RELEASE_WAIT_MS / 60_000} minutes`, { cause: error });
    }
    await new Promise((wake) => setTimeout(wake, RELEASE_POLL_MS));
  }
}
