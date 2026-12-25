import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import {
  FLEET_CORE_SURFACE,
  FROZEN_V1_324_0_SURFACE,
  checkExternalDependencyRangeSync,
  checkPublishedManifest,
  checkReleaseDirSurface,
  checkTarballSurface,
  checkWorkspacePackageSurface,
  inspectDtsSurface,
  prepareIsolatedSmokeEnv,
} from "./check-dist-package-surface.mjs";
import { createPublishedFleetCoreManifest } from "./pack-fleet-console-manifest.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHECK_SCRIPT = path.join(__dirname, "check-dist-package-surface.mjs");
const TEST_VERSION = "1.324.0";

function createTarGz(entries) {
  const blocks = [];
  for (const entry of entries) {
    const content = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, "utf8");
    const mode = entry.mode ?? 0o644;
    const header = Buffer.alloc(512);
    const nameBytes = Buffer.from(entry.name, "utf8");
    assert.ok(nameBytes.length <= 100, `test fixture tar path too long: ${entry.name}`);
    nameBytes.copy(header, 0);
    header.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(content.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156);
    header[156] = 0x30; // regular file
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let checksum = 0;
    for (let i = 0; i < 512; i += 1) checksum += header[i];
    header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    blocks.push(header);
    if (content.length > 0) {
      blocks.push(content);
      const pad = (512 - (content.length % 512)) % 512;
      if (pad > 0) blocks.push(Buffer.alloc(pad));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function buildValidPackageJson(overrides = {}) {
  const dependencies = {};
  for (const dep of FROZEN_V1_324_0_SURFACE.manifest.externalDependencies) {
    dependencies[dep] = "1.0.0";
  }
  return {
    name: FROZEN_V1_324_0_SURFACE.manifest.name,
    version: TEST_VERSION,
    type: FROZEN_V1_324_0_SURFACE.manifest.type,
    main: FROZEN_V1_324_0_SURFACE.manifest.main,
    types: FROZEN_V1_324_0_SURFACE.manifest.types,
    bin: { ...FROZEN_V1_324_0_SURFACE.manifest.bin },
    exports: JSON.parse(JSON.stringify(FROZEN_V1_324_0_SURFACE.manifest.exports)),
    files: [...FROZEN_V1_324_0_SURFACE.manifest.files],
    engines: { node: ">=20.19.0" },
    scripts: { ...FROZEN_V1_324_0_SURFACE.manifest.scripts },
    dependencies,
    ...overrides,
  };
}

function buildJsStub(runtimeNames, { shebang = true } = {}) {
  const decls = runtimeNames.map((name) => `const ${name} = 1;`).join("\n");
  const prefix = shebang ? "#!/usr/bin/env node\n" : "";
  return `${prefix}${decls}\nexport { ${runtimeNames.join(", ")} };\n`;
}

function buildDtsStub(declarationNames, header = "") {
  const decls = declarationNames.map((name) => `declare const ${name}: unknown;`).join("\n");
  return `${header}${decls}\nexport { ${declarationNames.join(", ")} };\n`;
}

function buildValidTarballFiles(mutate = () => {}) {
  const pkg = buildValidPackageJson();
  const files = new Map([
    ["package/package.json", { content: `${JSON.stringify(pkg, null, 2)}\n`, mode: 0o644 }],
    ["package/postinstall.mjs", { content: "// postinstall\n", mode: 0o644 }],
    ["package/AGENTS.md", { content: "# Fleet Console\n", mode: 0o644 }],
    ["package/README.md", { content: "# README\n", mode: 0o644 }],
    ["package/dist/fleet.mjs", { content: "#!/usr/bin/env node\nconsole.log('fleet');\n", mode: 0o755 }],
    ["package/dist/cli.mjs", { content: buildJsStub(FROZEN_V1_324_0_SURFACE.exports.cli.runtime), mode: 0o755 }],
    [
      "package/dist/cli.d.ts",
      {
        content: buildDtsStub(
          FROZEN_V1_324_0_SURFACE.exports.cli.declaration,
          "/** JSDoc citing `@fleet-console/lifecycle` must not trigger a false positive. */\n",
        ),
        mode: 0o644,
      },
    ],
    ["package/dist/console-reaper.mjs", { content: "#!/usr/bin/env node\n", mode: 0o755 }],
    ["package/dist/lifecycle-worker-runtime.mjs", { content: "#!/usr/bin/env node\n", mode: 0o755 }],
    ["package/dist/access-protocol.mjs", { content: buildJsStub(FROZEN_V1_324_0_SURFACE.exports.accessProtocol.runtime), mode: 0o755 }],
    ["package/dist/access-protocol.d.ts", { content: buildDtsStub(FROZEN_V1_324_0_SURFACE.exports.accessProtocol.declaration), mode: 0o644 }],
    ["package/dist/desktop-protocol.mjs", { content: buildJsStub(FROZEN_V1_324_0_SURFACE.exports.desktopProtocol.runtime), mode: 0o755 }],
    ["package/dist/desktop-protocol.d.ts", { content: buildDtsStub(FROZEN_V1_324_0_SURFACE.exports.desktopProtocol.declaration), mode: 0o644 }],
    [
      "package/dist/client/index.html",
      {
        content: [
          "<!doctype html><html><head>",
          '<script src="/console/theme-boot.js"></script>',
          '<link rel="icon" href="/console/favicon.svg" />',
          '<script type="module" src="/console/assets/index-abc.js"></script>',
          '<link rel="stylesheet" href="/console/assets/index-abc.css" />',
          "</head><body></body></html>",
        ].join("\n"),
        mode: 0o644,
      },
    ],
    ["package/dist/client/theme-boot.js", { content: "// theme\n", mode: 0o644 }],
    ["package/dist/client/favicon.svg", { content: "<svg/>", mode: 0o644 }],
    ["package/dist/client/assets/index-abc.js", { content: "console.log(1);\n", mode: 0o644 }],
    ["package/dist/client/assets/index-abc.css", { content: "body{}\n", mode: 0o644 }],
  ]);
  mutate(files, pkg);
  return [...files.entries()].map(([name, entry]) => ({ name, ...entry }));
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

async function withReleaseFixture({ mutateTarball, mutateReleaseDir } = {}, run) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "surface-fixture-"));
  const releaseDir = path.join(dir, "release");
  mkdirSync(releaseDir, { recursive: true });
  try {
    const tgzBuf = createTarGz(buildValidTarballFiles(mutateTarball));
    const tarballName = `fleet-console-${TEST_VERSION}.tgz`;
    const tarballPath = path.join(releaseDir, tarballName);
    const aliasPath = path.join(releaseDir, "fleet-console.tgz");
    writeFileSync(tarballPath, tgzBuf);
    writeFileSync(aliasPath, tgzBuf);

    const manifest = {
      schema: 1,
      package: "@dotobokuri/fleet-console",
      version: TEST_VERSION,
      tag: `v${TEST_VERSION}`,
      tarball: { name: tarballName, size: tgzBuf.length, sha256: sha256(tgzBuf) },
      engines: { node: ">=20.19.0" },
    };
    const manifestBuf = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    writeFileSync(path.join(releaseDir, "fleet-console-release.json"), manifestBuf);

    const sums = [
      `${sha256(tgzBuf)}  ${tarballName}`,
      `${sha256(tgzBuf)}  fleet-console.tgz`,
      `${sha256(manifestBuf)}  fleet-console-release.json`,
    ].join("\n") + "\n";
    writeFileSync(path.join(releaseDir, "fleet-console-SHA256SUMS.txt"), sums);

    if (mutateReleaseDir) mutateReleaseDir(releaseDir, { tarballPath, aliasPath, manifest });
    return await run({ dir, releaseDir, tarballPath });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Needs the assembled runtime/fleet-console/dist, so it runs only with FLEET_BUILT_SMOKE=1 like the other
// built-artifact tests. The same gate always runs at the end of the fleet-console build (--workspace).
const runBuiltSmoke = process.env.FLEET_BUILT_SMOKE === "1";
const WORKSPACE_GATE_SKIP_REASON =
  "needs the assembled runtime/fleet-console/dist; set FLEET_BUILT_SMOKE=1 after building " +
  "(the fleet-console build already runs this gate with --workspace)";

test("the assembled repository workspace passes the v1.324.0 package surface gate", {
  skip: runBuiltSmoke ? false : WORKSPACE_GATE_SKIP_REASON,
}, async () => {
  const result = await checkWorkspacePackageSurface();
  assert.equal(result.ok, true, `workspace surface check failed:\n${result.problems.join("\n")}`);
  assert.equal(result.exports.desktopProtocol.ok, true);
  assert.equal(result.exports.accessProtocol.ok, true);
  assert.equal(result.exports.cli.ok, true);
  assert.equal(result.dependencySync.ok, true);
});

test("valid fake release directory passes and CLI --json writes machine-readable report", async () => {
  await withReleaseFixture({}, async ({ dir, releaseDir }) => {
    const result = await checkReleaseDirSurface(releaseDir, { expectedVersion: TEST_VERSION, repoRoot: null });
    assert.equal(result.ok, true, `expected valid fixture to pass, got: ${result.problems.join("; ")}`);

    const jsonFile = path.join(dir, "out", "report.json");
    const stdout = execFileSync(
      process.execPath,
      [CHECK_SCRIPT, "--release-dir", releaseDir, "--no-repo-sync", "--json", jsonFile],
      { encoding: "utf8" },
    );
    assert.match(stdout, /\[PASS\]/);
    const written = JSON.parse(readFileSync(jsonFile, "utf8"));
    assert.equal(written.ok, true);
    assert.equal(written.baselineTag, "v1.324.0");
    assert.equal(written.exports.cli.ok, true);
  });
});

test("missing dist/client/index.html fails and cites old Desktop/Mobile /console/ guarantee", async () => {
  await withReleaseFixture(
    {
      mutateTarball: (files) => {
        files.delete("package/dist/client/index.html");
      },
    },
    async ({ tarballPath }) => {
      const result = await checkTarballSurface(tarballPath, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(
        result.problems.some((p) => p.includes("dist/client/index.html") && p.includes("/console/") && /old Desktop/i.test(p)),
        `expected old Desktop/Mobile /console/ reason, got: ${result.problems.join("; ")}`,
      );
    },
  );
});

test("detects missing required files, unexpected top-level dist bundles, and wrong archive prefix", async () => {
  await withReleaseFixture(
    {
      mutateTarball: (files) => {
        files.delete("package/dist/console-reaper.mjs");
      },
    },
    async ({ tarballPath }) => {
      const result = await checkTarballSurface(tarballPath, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(result.problems.some((p) => p.includes("dist/console-reaper.mjs")));
    },
  );

  await withReleaseFixture(
    {
      mutateTarball: (files) => {
        files.set("package/dist/stray.mjs", { content: "export {};\n", mode: 0o755 });
      },
    },
    async ({ tarballPath }) => {
      const result = await checkTarballSurface(tarballPath, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(result.problems.some((p) => p.includes("dist/stray.mjs")));
    },
  );

  await withReleaseFixture(
    {
      mutateTarball: (files) => {
        files.set("wrong-root/README.md", { content: "oops\n", mode: 0o644 });
      },
    },
    async ({ tarballPath }) => {
      const result = await checkTarballSurface(tarballPath, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(result.problems.some((p) => p.includes('does not start with "package/"')));
    },
  );
});

test("detects forbidden leaks (node_modules, .map, .tsbuildinfo, src/)", async () => {
  for (const leakedPath of [
    "package/node_modules/ws/index.js",
    "package/dist/cli.mjs.map",
    "package/dist/tsconfig.tsbuildinfo",
    "package/src/internal.ts",
  ]) {
    await withReleaseFixture(
      {
        mutateTarball: (files) => {
          files.set(leakedPath, { content: "leak\n", mode: 0o644 });
        },
      },
      async ({ tarballPath }) => {
        const result = await checkTarballSurface(tarballPath, { expectedVersion: TEST_VERSION, repoRoot: null });
        assert.equal(result.ok, false, `expected leak "${leakedPath}" to fail`);
        assert.ok(result.problems.some((p) => p.includes("forbidden entry")));
      },
    );
  }
});

test("detects non-executable dist bundle mode, missing shebang, and broken index.html asset refs", async () => {
  await withReleaseFixture(
    {
      mutateTarball: (files) => {
        const cli = files.get("package/dist/cli.mjs");
        files.set("package/dist/cli.mjs", { ...cli, mode: 0o644 });
      },
    },
    async ({ tarballPath }) => {
      const result = await checkTarballSurface(tarballPath, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(result.problems.some((p) => p.includes("not executable")));
    },
  );

  await withReleaseFixture(
    {
      mutateTarball: (files) => {
        files.set("package/dist/fleet.mjs", { content: "console.log('no shebang');\n", mode: 0o755 });
      },
    },
    async ({ tarballPath }) => {
      const result = await checkTarballSurface(tarballPath, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(result.problems.some((p) => p.includes("shebang")));
    },
  );

  await withReleaseFixture(
    {
      mutateTarball: (files) => {
        files.delete("package/dist/client/assets/index-abc.css");
      },
    },
    async ({ tarballPath }) => {
      const result = await checkTarballSurface(tarballPath, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(result.problems.some((p) => p.includes("index-abc.css")));
    },
  );
});

test("rejects each single-field published package.json surface violation", () => {
  const cases = [
    ["private: true", { private: true }, /private/],
    ["wrong name", { name: "@dotobokuri/other" }, /name/],
    ["wrong bin", { bin: { fleet: "./dist/fleet.mjs" } }, /bin/],
    ["missing export", { exports: { "./cli": FROZEN_V1_324_0_SURFACE.manifest.exports["./cli"] } }, /exports/],
    ["engines.node above 22.23.1", { engines: { node: ">=22.24.0" } }, /22\.23\.1/],
    ["wrong scripts", { scripts: { postinstall: "echo hi", build: "tsup" } }, /scripts/],
    ["workspace: in devDependencies", { devDependencies: { "@fleet-console/core": "workspace:*" } }, /workspace:/],
  ];

  for (const [label, overrides, pattern] of cases) {
    const result = checkPublishedManifest(buildValidPackageJson(overrides), { expectedVersion: TEST_VERSION });
    assert.equal(result.ok, false, `expected "${label}" to fail`);
    assert.ok(result.problems.some((p) => pattern.test(p)), `expected "${label}" to match ${pattern}, got: ${result.problems.join("; ")}`);
  }

  const missingDepPkg = buildValidPackageJson();
  delete missingDepPkg.dependencies.ws;
  const missingDep = checkPublishedManifest(missingDepPkg, { expectedVersion: TEST_VERSION });
  assert.equal(missingDep.ok, false);
  assert.ok(missingDep.problems.some((p) => p.includes("missing required external") && p.includes("ws")));

  const extraDepPkg = buildValidPackageJson();
  extraDepPkg.dependencies.react = "^19.0.0";
  const extraDep = checkPublishedManifest(extraDepPkg, { expectedVersion: TEST_VERSION });
  assert.equal(extraDep.ok, false);
  assert.ok(extraDep.problems.some((p) => p.includes("unexpected external") && p.includes("react")));
});

test("rejects .d.ts workspace/relative leaks and export drift while allowing JSDoc prose", () => {
  const cliExports = FROZEN_V1_324_0_SURFACE.exports.cli.declaration;

  const clean = inspectDtsSurface(
    buildDtsStub(cliExports, "/** Refers to `@fleet-console/lifecycle` in JSDoc only. */\n"),
    cliExports,
    "dist/cli.d.ts",
  );
  assert.equal(clean.ok, true, `expected JSDoc-only mention to pass, got: ${clean.problems.join("; ")}`);

  const pkgLeak = inspectDtsSurface(
    buildDtsStub(cliExports, "import { ConsoleProbeResult } from '@fleet-console/lifecycle';\n"),
    cliExports,
    "dist/cli.d.ts",
  );
  assert.equal(pkgLeak.ok, false);
  assert.ok(pkgLeak.problems.some((p) => p.includes("@fleet-console/lifecycle")));

  const relLeak = inspectDtsSurface(
    buildDtsStub(cliExports, "import { ConsoleProbeResult } from './health.js';\n"),
    cliExports,
    "dist/cli.d.ts",
  );
  assert.equal(relLeak.ok, false);
  assert.ok(relLeak.problems.some((p) => p.includes("./health.js")));

  const wsLeak = inspectDtsSurface(
    buildDtsStub(cliExports, "// workspace:*\n"),
    cliExports,
    "dist/cli.d.ts",
  );
  assert.equal(wsLeak.ok, false);
  assert.ok(wsLeak.problems.some((p) => p.includes("workspace:")));

  const missingExport = inspectDtsSurface(buildDtsStub(cliExports.slice(1)), cliExports, "dist/cli.d.ts");
  assert.equal(missingExport.ok, false);
  assert.ok(missingExport.problems.some((p) => p.includes("missing export")));
});

test("rejects release asset quartet mismatches (alias, checksums, manifest size/sha256)", async () => {
  await withReleaseFixture(
    {
      mutateReleaseDir: (_releaseDir, { aliasPath }) => {
        writeFileSync(aliasPath, Buffer.from("corrupted-alias"));
      },
    },
    async ({ releaseDir }) => {
      const result = await checkReleaseDirSurface(releaseDir, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(result.problems.some((p) => p.includes("not byte-identical")));
    },
  );

  await withReleaseFixture(
    {
      mutateReleaseDir: (releaseDir) => {
        const sumsPath = path.join(releaseDir, "fleet-console-SHA256SUMS.txt");
        writeFileSync(sumsPath, readFileSync(sumsPath, "utf8").replace(/^[0-9a-f]{64}/, "0".repeat(64)));
      },
    },
    async ({ releaseDir }) => {
      const result = await checkReleaseDirSurface(releaseDir, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(result.problems.some((p) => p.includes("fleet-console-SHA256SUMS.txt mismatch")));
    },
  );

  await withReleaseFixture(
    {
      mutateReleaseDir: (releaseDir, { manifest }) => {
        const broken = { ...manifest, tarball: { ...manifest.tarball, size: manifest.tarball.size + 1 } };
        writeFileSync(path.join(releaseDir, "fleet-console-release.json"), `${JSON.stringify(broken, null, 2)}\n`);
      },
    },
    async ({ releaseDir }) => {
      const result = await checkReleaseDirSurface(releaseDir, { expectedVersion: TEST_VERSION, repoRoot: null });
      assert.equal(result.ok, false);
      assert.ok(result.problems.some((p) => p.includes("tarball.size")));
    },
  );
});

test("detects external dependency version drift between fleet-console and fleet-core/agent-runtime", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dep-drift-fixture-"));
  try {
    mkdirSync(path.join(dir, "runtime/fleet-console"), { recursive: true });
    mkdirSync(path.join(dir, "runtime/fleet-core/foundation/agent-runtime"), { recursive: true });
    const consolePkg = buildValidPackageJson();
    const coreDeps = { ...consolePkg.dependencies };
    delete coreDeps["@anthropic-ai/claude-agent-sdk"];
    coreDeps.ws = "^9.0.0"; // intentional drift

    writeFileSync(path.join(dir, "runtime/fleet-console/package.json"), JSON.stringify(consolePkg, null, 2));
    writeFileSync(path.join(dir, "runtime/fleet-core/package.json"), JSON.stringify({ name: "@fleet-console/core", dependencies: coreDeps }, null, 2));
    writeFileSync(
      path.join(dir, "runtime/fleet-core/foundation/agent-runtime/package.json"),
      JSON.stringify({ name: "@fleet-console/agent-runtime", dependencies: { "@anthropic-ai/claude-agent-sdk": "1.0.0", fflate: "1.0.0" } }, null, 2),
    );

    const result = checkExternalDependencyRangeSync(dir);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((p) => p.includes('"ws"') && p.includes("version drift")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isolates smoke HOME, XDG, npm cache, and agent CLI stubs strictly inside the sandbox", () => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), "smoke-env-unit-"));
  const insideSandbox = (candidate) => {
    const rel = path.relative(sandbox, candidate);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  };
  try {
    const hostEnv = {
      HOME: "/Users/real-person",
      USERPROFILE: "C:\\Users\\real-person",
      HOMEDRIVE: "C:",
      HOMEPATH: "\\Users\\real-person",
      XDG_CONFIG_HOME: "/Users/real-person/.config",
      CLAUDE_BIN: "/Users/real-person/.local/bin/claude",
      CLAUDE_CONFIG_DIR: "/Users/real-person/.claude",
      CODEX_BIN: "/usr/local/bin/codex",
      AGY_BIN: "/usr/local/bin/agy",
      FLEET_DATA_DIR: "/Users/real-person/.fleet",
      FLEET_DESKTOP_OWNER_ID: "host-desktop-owner",
      npm_config_prefix: "/usr/local",
      PATH: "/usr/bin:/bin",
    };

    const posix = prepareIsolatedSmokeEnv(path.join(sandbox, "posix"), { baseEnv: hostEnv, platform: "darwin" });
    for (const key of [
      "HOME",
      "USERPROFILE",
      "XDG_CONFIG_HOME",
      "XDG_CACHE_HOME",
      "XDG_DATA_HOME",
      "APPDATA",
      "LOCALAPPDATA",
      "npm_config_cache",
      "FLEET_DATA_DIR",
      "FLEET_CONSOLE_DATA_DIR",
      "FLEET_CONSOLE_DIR",
      "CLAUDE_BIN",
      "CODEX_BIN",
      "AGY_BIN",
    ]) {
      assert.ok(insideSandbox(posix.env[key]), `expected POSIX ${key} (${posix.env[key]}) inside sandbox`);
    }
    assert.equal(posix.env.HOMEDRIVE, undefined);
    assert.equal(posix.env.HOMEPATH, undefined);
    assert.equal(posix.env.CLAUDE_CONFIG_DIR, undefined);
    assert.equal(posix.env.FLEET_DESKTOP_OWNER_ID, undefined);
    assert.equal(posix.env.npm_config_prefix, undefined);
    assert.equal(posix.env.FLEET_CONSOLE_NO_AUTO_START, "1");
    assert.equal(posix.env.PATH.split(":")[0], posix.stubBinDir);
    assert.equal(readFileSync(posix.stubs.claude, "utf8"), "#!/bin/sh\nexit 0\n");
    assert.equal(readFileSync(posix.stubs.agy, "utf8"), "#!/bin/sh\nexit 0\n");

    const win = prepareIsolatedSmokeEnv(path.join(sandbox, "win"), {
      baseEnv: { ...hostEnv, Path: "C:\\Windows\\System32", PATH: undefined },
      platform: "win32",
    });
    assert.ok(insideSandbox(win.env.HOME));
    assert.ok(insideSandbox(win.env.USERPROFILE));
    assert.ok(insideSandbox(win.env.npm_config_cache));
    assert.ok(win.stubs.claude.endsWith("claude.cmd"));
    assert.ok(win.stubs.codex.endsWith("codex.cmd"));
    assert.ok(win.stubs.agy.endsWith("agy.cmd"));
    assert.equal(win.env.Path.split(";")[0], win.stubBinDir);
    assert.equal(readFileSync(win.stubs.claude, "utf8"), "@exit /b 0\r\n");
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("accepts a core package without the browser screen and rejects one that carries it", async () => {
  const toCore = (files) => {
    for (const name of [...files.keys()]) {
      if (name.startsWith("package/dist/client/") || name === "package/postinstall.mjs" || name === "package/AGENTS.md") files.delete(name);
    }
    files.set("package/package.json", { content: JSON.stringify(createPublishedFleetCoreManifest(buildValidPackageJson())), mode: 0o644 });
  };
  const check = ({ tarballPath }) => checkTarballSurface(tarballPath, { expectedVersion: TEST_VERSION, repoRoot: null, surface: FLEET_CORE_SURFACE });

  assert.deepEqual((await withReleaseFixture({ mutateTarball: toCore }, check)).problems, []);
  const leaked = await withReleaseFixture({ mutateTarball: (files) => {
    toCore(files);
    files.set("package/dist/client/index.html", { content: "<html></html>", mode: 0o644 });
  } }, check);
  assert.ok(leaked.problems.some((problem) => problem.includes("dist/client/index.html")));
});
