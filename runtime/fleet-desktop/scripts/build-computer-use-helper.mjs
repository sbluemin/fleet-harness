import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { codesignWithFallback, resolveDevCodesignIdentity, signingEnv } from "./dev-codesign.mjs";

// 릴리스 러너가 이전 릴리스에서 컴파일한 헬퍼를 두는 폴더. 소스와 도구 버전이 같을 때만 채워진다
// (.github/workflows/desktop-release.yml의 캐시 키). 번들 조립과 서명은 캐시와 상관없이 매번 한다.
const nativeCache = process.env.FLEET_DESKTOP_NATIVE_CACHE;

if (process.platform === "win32") {
  buildWindowsHelper();
  process.exit(0);
}
if (process.platform !== "darwin") process.exit(0);

const source = fileURLToPath(new URL("../native/computer-use", import.meta.url));
const app = fileURLToPath(new URL("../dist/helpers/Fleet%20Computer%20Use.app", import.meta.url));
const contents = join(app, "Contents");
const executable = "fleet-computer-use";
const build = ["build", "-c", "release", "--arch", "arm64"];
const cachedExecutable = nativeCache ? join(nativeCache, executable) : null;
let compiled = cachedExecutable && existsSync(cachedExecutable) ? cachedExecutable : null;
if (compiled) {
  process.stdout.write("using the cached Computer Use helper executable\n");
} else {
  execFileSync("/usr/bin/swift", build, { cwd: source, stdio: "inherit" });
  compiled = join(execFileSync("/usr/bin/swift", [...build, "--show-bin-path"], { cwd: source, encoding: "utf8" }).trim(), executable);
  if (cachedExecutable) {
    mkdirSync(nativeCache, { recursive: true });
    copyFileSync(compiled, cachedExecutable);
  }
}
rmSync(app, { recursive: true, force: true });
mkdirSync(join(contents, "MacOS"), { recursive: true });
copyFileSync(compiled, join(contents, "MacOS", executable));
writeFileSync(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.dotobokuri.fleet-console.computer-use</string>
  <key>CFBundleExecutable</key><string>${executable}</string>
  <key>CFBundleName</key><string>Fleet Computer Use</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
`);
// Seal the compiled platform ABI marker inside the helper bundle before signing.
mkdirSync(join(contents, "Resources"), { recursive: true });
writeFileSync(join(contents, "Resources", "computer-use-platform-version"), "1\n");
// 개발 실행은 이 헬퍼를 그대로 쓴다. Fleet Console Dev와 같은 ID로 서명해 릴리스(앱과 같은 팀으로 헬퍼 서명)와 맞춘다.
// 설치본은 electron-builder가 Developer ID로 다시 서명하므로 여기의 ID와 무관하다.
await codesignWithFallback("Fleet Computer Use helper", await resolveDevCodesignIdentity(), async (identity) => {
  execFileSync("/usr/bin/codesign", ["--force", "--sign", identity, "--timestamp=none", app], { stdio: "inherit", env: signingEnv() });
}, (message) => process.stdout.write(`${message}\n`), { advice: false });

/** Windows 헬퍼: x64·arm64 self-contained single-file .NET 실행 파일 + 각 폴더의 플랫폼 ABI marker. 사용자 설치에 .NET이 필요 없다. */
function buildWindowsHelper() {
  const project = fileURLToPath(new URL("../native/computer-use-windows/Helper/FleetComputerUse.Helper.csproj", import.meta.url));
  // 릴리스 패키징(FLEET_REQUIRE_COMPUTER_USE_HELPER=1)만 헬퍼 없이 진행하지 못한다. 개발자 빌드와 다른 CI 잡은 경고 후 건너뛴다.
  const required = process.env.FLEET_REQUIRE_COMPUTER_USE_HELPER === "1";
  const skip = (reason) => {
    if (required) throw new Error(reason);
    process.stdout.write("warning: skipping the Windows Computer Use helper build: " + reason + "\n");
  };
  if (spawnSync("dotnet", ["--version"], { stdio: "ignore", shell: false }).status !== 0) {
    return skip("The .NET SDK (10.x) is required to build the Windows Computer Use helper, but `dotnet` was not found on PATH. Install it from https://dotnet.microsoft.com/download/dotnet/10.0");
  }
  if (!existsSync(project)) return skip(`Windows Computer Use helper project is missing: ${project}`);
  for (const target of [
    { runtimeIdentifier: "win-x64", directoryName: "fleet-computer-use" },
    { runtimeIdentifier: "win-arm64", directoryName: "fleet-computer-use-arm64" },
  ]) {
    const output = fileURLToPath(new URL(`../dist/helpers/${target.directoryName}`, import.meta.url));
    const cached = nativeCache ? join(nativeCache, target.directoryName) : null;
    rmSync(output, { recursive: true, force: true });
    if (cached && existsSync(join(cached, "fleet-computer-use.exe"))) {
      process.stdout.write(`using the cached Computer Use helper (${target.runtimeIdentifier})\n`);
      cpSync(cached, output, { recursive: true });
      continue;
    }
    mkdirSync(output, { recursive: true });
    execFileSync("dotnet", ["publish", project, "-c", "Release", "-r", target.runtimeIdentifier, "--self-contained", "true", "-p:PublishSingleFile=true", "-p:DebugType=None", "-o", output], { stdio: "inherit" });
    if (!existsSync(join(output, "fleet-computer-use.exe"))) throw new Error(`dotnet publish (${target.runtimeIdentifier}) did not produce fleet-computer-use.exe in ${output}`);
    writeFileSync(join(output, "computer-use-platform-version"), "1\n");
    if (cached) cpSync(output, cached, { recursive: true });
  }
}
