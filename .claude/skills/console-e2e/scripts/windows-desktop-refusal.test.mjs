import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';

// Load the actual entrypoints and their local imports, NOT the host's OS modules. No
// launch command, user path, PID or credential is passed to a host CLI. Keep the VM
// flag inside a test worker rather than requiring it in anyone's Node environment.
const cli = ['prepare-owned-desktop', 'launch-owned-desktop', 'desktop-preflight',
  'stop-owned-desktop', 'quit-owned-desktop', 'launch-owned-lock-dialog'];
const files = new Set([...cli, 'isolated-env'].map(n => `${n}.mjs`));
const sentinel = 'COMMAND_SENTINEL_MUST_NOT_RUN';

async function observe(name, args, platform = 'win32', env = {}, legacyNode = false) {
  const win = platform === 'win32', p = win ? path.win32 : path.posix;
  const scripts = win ? 'C:\\mock cli' : '/mock-cli', entry = p.join(scripts, `${name}.mjs`);
  const toPath = u => fileURLToPath(u, { windows: win });
  const toURL = f => pathToFileURL(f, { windows: win });
  const effects = [], messages = [];
  const deny = kind => (...params) => { effects.push([kind, params.flat().includes(sentinel)]); throw Error(`forbidden ${kind}`); };
  const traps = (label, names) => Object.fromEntries(names.split(' ').map(n => [n, deny(`${label}.${n}`)]));
  const proc = { platform, argv: ['virtual-node', entry, ...args], env,
    exitCode: 0, exit(code) { this.exitCode = code; }, kill: deny('process.kill'), stderr: { write: s => messages.push(s) } };
  const context = vm.createContext({ process: proc, URL, console: { log: s => messages.push(s), error: s => messages.push(s) }, fetch: deny('fetch'), WebSocket: deny('WebSocket') });
  const builtins = {
    'node:child_process': traps('child', 'spawn spawnSync execFileSync'),
    'node:fs': { ...traps('fs', 'accessSync existsSync lstatSync mkdirSync mkdtempSync readdirSync readFileSync readlinkSync rmSync symlinkSync writeFileSync'), constants: {},
      // A CLI may resolve only its own script's identity when deciding if an import is direct.
      realpathSync(f) { if (p.dirname(f) === scripts && files.has(p.basename(f))) return f; return deny('fs.realpathSync')(f); } },
    'node:os': { ...traps('os', 'homedir userInfo'), constants: {} },
    'node:crypto': traps('crypto', 'createHash'), 'node:path': { default: p },
    'node:url': { fileURLToPath: toPath, pathToFileURL: toURL },
  };
  const cache = new Map();
  function load(id) {
    if (cache.has(id)) return cache.get(id);
    let mod;
    if (Object.hasOwn(builtins, id)) {
      const mock = builtins[id];
      mod = new vm.SyntheticModule(Object.keys(mock), function() { for (const [n, v] of Object.entries(mock)) this.setExport(n, v); }, { context });
    } else {
      assert.ok(id.startsWith('./') && files.has(id.slice(2)), `unexpected dependency ${id}`);
      const url = toURL(p.join(scripts, id.slice(2))).href;
      mod = new vm.SourceTextModule(readFileSync(new URL(id, import.meta.url), 'utf8'), { context, identifier: url,
        initializeImportMeta(meta) { meta.url = url; if (!legacyNode) meta.main = toPath(url) === entry; } });
    }
    cache.set(id, mod); return mod;
  }
  const root = load(`./${name}.mjs`); await root.link(load); await root.evaluate();
  // stop/quit report their status in main().then(...).
  await Promise.resolve();
  return { exit: proc.exitCode, effects, output: messages.join('\n') };
}

async function verify() {
  const wt = 'C:\\target', run = 'C:\\run', slot = `${run}\\console`;
  const ports = ['--cdp-port', '41001', '--inspector-port', '41002'];
  const prepared = [wt, '--run-dir', run, ...ports, '--agent-cli', 'fake'];
  const preflight = [wt, '--console-dir', slot, ...ports];
  const command = ['--', 'env', '-i', `FLEET_CONSOLE_DATA_DIR=${slot}`, sentinel];
  const lock = [wt, '--run-dir', run];
  const cases = [
    [cli[0], prepared], [cli[0], [...prepared, '--dry-run']], [cli[1], [...preflight, ...command]], [cli[1], [...preflight, '--dry-run']],
    [cli[2], [...preflight, '--json']], [cli[2], [wt, '--occlusion', '--json']],
    [cli[3], [wt, '--console-dir', slot, '--cdp-port', '41001', '--force']], [cli[3], [wt, '--dry-run']],
    [cli[4], ['41002', '31415', wt, '--cdp-port', '41001']], [cli[5], [...lock, '--record-sentinel']],
    [cli[5], [...lock, ...ports, ...command]], [cli[5], [...lock, ...ports, '--dry-run']],
  ];
  for (const [name, args] of cases) {
    const result = await observe(name, args);
    assert.equal(result.exit, 20, name); assert.deepEqual(result.effects, [], name);
    assert.match(result.output, /local Windows Desktop .*unsupported/, name); assert.ok(!result.output.includes(sentinel));
    if (name === cli[2]) { const json = JSON.parse(result.output); assert.equal(json.lane, 'blocked'); assert.equal(json.exitCode, 20); }
  }
  for (const name of [cli[3], cli[4]]) { const r = await observe(name, [], 'win32', {}, true); assert.equal(r.exit, 20); assert.deepEqual(r.effects, []); }
  // Preserve the remote selection's no-local-fallback result, even for an empty value.
  for (const platform of ['win32', 'darwin', 'linux']) {
    for (const target of ['', 'mock-remote']) {
      const r = await observe(cli[1], [...preflight, ...command], platform, { FLEET_E2E_SSH_TARGET: target });
      assert.equal(r.exit, 20); assert.deepEqual(r.effects, []); assert.match(r.output, /no local fallback/);
    }
    if (platform !== 'win32') {
      const r = await observe(cli[1], [...preflight, ...command], platform);
      assert.equal(r.exit, 20); assert.deepEqual(r.effects, [['child.spawnSync', false]]); // original preflight, never the command
      for (const name of [cli[3], cli[4]]) { const probe = await observe(name, [], platform); assert.equal(probe.exit, 2); assert.deepEqual(probe.effects, []); }
    }
  }
}

if (isMainThread) {
  test('public Windows Desktop CLIs refuse before probes, writes, launch commands or signals', async () => {
    const worker = new Worker(new URL(import.meta.url), { execArgv: ['--experimental-vm-modules'] });
    const [exit] = await once(worker, 'exit'); assert.equal(exit, 0);
  });
} else { await verify(); parentPort.close(); }
