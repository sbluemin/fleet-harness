#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const CANARY = 'refs/heads/canary';
const SHA = /^[0-9a-f]{40}$/;
const ID = /^[0-9a-f-]{36}$/;
const DIST = 'runtime/fleet-console/dist';
const LOOPBACK = '127.0.0.1';
const READY_MS = 45_000;
const STOP_MS = 45_000;

function child(bin, args, options) {
  const proc = spawn(bin, args, options);
  const running = { proc, outcome: null };
  running.exit = new Promise((ok) => {
    const done = (outcome) => { running.outcome = outcome; ok(outcome); };
    proc.once('error', (error) => done({ error }));
    proc.once('exit', (code, signal) => done({ code, signal }));
  });
  return running;
}

async function stopCommandGroup(pid) {
  if (!pid) return;
  const send = (signal) => {
    try { process.kill(-pid, signal); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  };
  if (!send('SIGTERM')) return;
  const deadline = performance.now() + 1_000;
  while (send(0)) {
    if (performance.now() >= deadline) {
      send('SIGKILL');
      return;
    }
    await delay(50);
  }
}

async function command(bin, args, { cwd, env, signal }, capture = false) {
  signal.throwIfAborted();
  // These commands can spawn package scripts or Git transport helpers. Give each
  // command its own process group; never signal the supervisor or Console group.
  const running = child(bin, args, { cwd, env, detached: true, stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'] });
  let stopped;
  const abort = () => {
    stopped = stopCommandGroup(running.proc.pid).then(() => null, (error) => error);
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const output = [];
    const collected = capture ? (async () => {
      for await (const chunk of running.proc.stdout) output.push(chunk);
    })() : null;
    const [result] = await Promise.all([running.exit, collected]);
    signal.throwIfAborted();
    if (result.error || result.code !== 0) {
      throw new Error(`${bin} ${args[bin === 'git' ? 2 : 0]} failed (${result.error?.code ?? result.signal ?? result.code})`);
    }
    return Buffer.concat(output).toString('utf8').trim();
  } finally {
    signal.removeEventListener('abort', abort);
    const stopError = await stopped;
    if (stopError) throw stopError;
  }
}

// The transport and build have their own HOME and no inherited session, proxy or credential variables.
function buildEnvironment(home, path) {
  return {
    HOME: home, PATH: path, CI: 'true', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:file',
  };
}

async function canaryTip(git, remote) {
  await git(['fetch', '--no-tags', '--no-recurse-submodules', remote, CANARY]);
  const sha = await git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], true);
  if (!SHA.test(sha)) throw new Error('Git did not resolve a full canary commit ID');
  return sha;
}

function inside(parent, path) {
  const rel = relative(parent, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function buildPath(root, { sha, id }) {
  if (!SHA.test(sha) || !ID.test(id)) throw new Error('Invalid saved release');
  return join(root, `${sha}-${id}`);
}

function marker({ id }) {
  return `fleet-refresh-${id}.txt`;
}

async function stage({ git, env, root, sha, signal }) {
  const release = { sha, id: randomUUID() };
  const cwd = buildPath(root, release);
  await git(['worktree', 'add', '--detach', cwd, sha]);
  await command('pnpm', ['install', '--frozen-lockfile'], { cwd, env, signal });
  await command('pnpm', ['--filter', '@dotobokuri/fleet-console...', 'build'], { cwd, env, signal });
  await readFile(join(cwd, DIST, 'cli.mjs'));
  await readFile(join(cwd, DIST, 'client/index.html'));
  await writeFile(join(cwd, DIST, 'client/assets', marker(release)), `${sha}\n`, { flag: 'wx' });
  return release;
}

async function requireFreePort(port) {
  const server = createServer();
  await new Promise((ok, reject) => server.once('error', reject).listen(port, LOOPBACK, ok));
  await new Promise((ok, reject) => server.close((err) => err ? reject(err) : ok()));
}

async function isServing(port, release) {
  // The unique asset proves this particular build tree is serving, without opening the
  // Console lock, a protected endpoint, a browser session, or a model connection.
  try {
    const response = await fetch(`http://${LOOPBACK}:${port}/console/assets/${marker(release)}`, {
      redirect: 'error', signal: AbortSignal.timeout(1_000),
    });
    if (response.ok && await response.text() === `${release.sha}\n`) return true;
    await response.body?.cancel().catch(() => {});
  } catch { /* Not serving yet. */ }
  return false;
}

async function start(runtime, release) {
  await requireFreePort(runtime.port);
  const cwd = buildPath(runtime.root, release);
  runtime.running = child(process.execPath, [join(cwd, DIST, 'cli.mjs'), 'serve'], {
    cwd, env: { ...runtime.env, FLEET_CONSOLE_RESUME_PORT: String(runtime.port) }, stdio: 'inherit',
  });
  const started = performance.now();
  while (!runtime.signal.aborted && performance.now() - started < READY_MS) {
    await delay(200);
    const exited = runtime.running.outcome;
    if (exited) throw new Error(`Console exited before readiness (${exited.error?.code ?? exited.signal ?? exited.code})`);
    if (await isServing(runtime.port, release) && !runtime.running.outcome) return;
  }
  throw new Error('Console did not serve the expected build on the requested port');
}

async function stop(runtime, { failedStart = false, exiting = false } = {}) {
  const { running } = runtime;
  if (!running) return;
  if (running.outcome) {
    runtime.running = null;
    if (failedStart || exiting) return;
    throw new Error('Active Console exited before stop; check the slot before restarting');
  }
  running.proc.kill('SIGTERM');
  const timeout = new AbortController();
  try {
    const outcome = await Promise.race([running.exit, delay(STOP_MS, null, { signal: timeout.signal })]);
    if (!outcome) throw new Error('Owned Console has not exited; refusing to start another');
    runtime.running = null;
    if (outcome.code !== 0 && outcome.signal !== 'SIGTERM' && !outcome.error) {
      throw new Error('Owned Console did not shut down cleanly; check the slot before restarting');
    }
  } finally {
    timeout.abort();
  }
}

async function loadState(file, remote) {
  let state;
  try {
    state = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { remote, active: null, rejected: null };
  }
  if (state.remote !== remote) throw new Error('Refresh directory belongs to a different canary source');
  return state;
}

async function saveState(file, state) {
  const tmp = `${file}.${randomUUID()}`;
  await writeFile(tmp, `${JSON.stringify(state)}\n`, { flag: 'wx', mode: 0o600 });
  await rename(tmp, file);
}

function event(kind, release) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event: kind, sha: release.sha }));
}

async function watch({ dir, remote, pollMs, runtime, env }) {
  const mirror = join(dir, 'git');
  const { signal } = runtime;
  const git = (args, capture) => command('git', ['--git-dir', mirror, ...args], { cwd: dir, env, signal }, capture);
  const file = join(dir, 'state.json');
  let state = await loadState(file, remote);
  await mkdir(mirror, { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
  if (await realpath(mirror) !== mirror) throw new Error('Git storage must not be a symlink');
  await git(['init', '--bare', '--quiet']);
  if (state.active) {
    await start(runtime, state.active);
    event('resumed', state.active);
  }
  while (!runtime.signal.aborted) {
    const tick = async () => {
      let sha;
      let candidate;
      try {
        sha = await canaryTip(git, remote);
        if (state.active?.sha === sha || state.rejected === sha || runtime.signal.aborted) return;
        if (state.active) await git(['merge-base', '--is-ancestor', state.active.sha, sha]);
        event('building', { sha });
        candidate = await stage({ git, env, root: runtime.root, sha, signal });
      } catch (error) {
        if (signal.aborted) {
          if (error.name === 'AbortError') return;
          throw error;
        }
        console.error(`[refresh] ${error.message}`);
        if (sha) {
          state = { ...state, rejected: sha };
          await saveState(file, state);
          event('build-rejected', { sha });
        }
        return;
      }
      if (runtime.signal.aborted) return;
      const active = state.active;
      // The running build stays byte-for-byte untouched through polling and candidate builds.
      await stop(runtime);
      if (runtime.signal.aborted) return;
      try {
        await start(runtime, candidate);
        const next = { remote, active: candidate, rejected: null };
        await saveState(file, next);
        state = next;
        event('activated', candidate);
      } catch (error) {
        console.error(`[refresh] ${error.message}`);
        await stop(runtime, { failedStart: true });
        if (runtime.signal.aborted) return;
        if (active) {
          await start(runtime, active);
          event('rolled-back', active);
        }
        state = { ...state, rejected: sha };
        await saveState(file, state);
        event('start-rejected', candidate);
      }
    };
    await tick();
    if (runtime.signal.aborted) return;
    await delay(pollMs, null, { signal: runtime.signal }).catch((error) => {
      if (error.name !== 'AbortError') throw error;
    });
    if (runtime.running?.outcome && !runtime.signal.aborted) {
      throw new Error('Active Console exited; refusing to assume the slot is healthy');
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    'refresh-dir': { type: 'string' }, remote: { type: 'string' }, port: { type: 'string' },
    'poll-ms': { type: 'string', default: '60000' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/canary-console-refresh.mjs --refresh-dir ABS_PATH --remote HTTPS_URL --port PORT [--poll-ms 60000]');
    return;
  }
  if (process.platform === 'win32') throw new Error('This runner requires a POSIX host');
  if (!values['refresh-dir'] || !isAbsolute(values['refresh-dir'])) throw new Error('Specify a dedicated absolute --refresh-dir');
  const remote = new URL(values.remote);
  if (!['https:', 'file:'].includes(remote.protocol) || remote.username || remote.password || remote.search || remote.hash) {
    throw new Error('Use an unauthenticated HTTPS or explicitly owned local file URL');
  }
  const port = Number(values.port);
  const pollMs = Number(values['poll-ms']);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Specify an unprivileged loopback port');
  if (!Number.isInteger(pollMs) || pollMs < 1000 || pollMs > 2 ** 31 - 1) throw new Error('Invalid polling interval');
  // The caller must choose the runtime's dedicated data and HOME explicitly. The launcher
  // does not copy credentials, merge defaults from installed Fleet, or initialize the slot.
  const env = Object.fromEntries([
    'HOME', 'PATH', 'TMPDIR', 'FLEET_DATA_DIR', 'FLEET_CONSOLE_DATA_DIR', 'FLEET_DESKTOP_DATA_DIR',
    'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_TMPDIR', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_BIN', 'FAKE_CLAUDE_DIR',
  ].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  const required = ['HOME', 'FLEET_DATA_DIR', 'FLEET_CONSOLE_DATA_DIR', 'FLEET_DESKTOP_DATA_DIR', 'CLAUDE_CONFIG_DIR'];
  for (const key of required) if (!env[key] || !isAbsolute(env[key])) throw new Error(`Set ${key} to the dedicated runtime's absolute path`);
  const requested = resolve(values['refresh-dir']);
  const dir = join(await realpath(dirname(requested)), basename(requested));
  const roots = {};
  for (const key of required) {
    const actual = await realpath(env[key]);
    if (inside(dir, actual) || inside(actual, dir)) throw new Error(`${key} must be separate from the refresh directory`);
    roots[key] = actual;
  }
  const created = await mkdir(dir, { mode: 0o700 }).then(() => true, (error) => {
    if (error.code !== 'EEXIST') throw error;
    return false;
  });
  if (await realpath(dir) !== dir) throw new Error('Refresh directory must not be a symlink');
  const lock = join(dir, 'refresh.lock');
  const ownership = await open(lock, 'wx', 0o600);
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on('SIGTERM', abort);
  process.on('SIGINT', abort);
  const runtime = { root: join(dir, 'builds'), port, env, signal: controller.signal, running: null };
  try {
    const binding = join(dir, 'binding.json');
    const identity = `${JSON.stringify({ remote: remote.href, port, roots })}\n`;
    if (created) await writeFile(binding, identity, { flag: 'wx', mode: 0o600 });
    else if (await realpath(binding) !== binding || await readFile(binding, 'utf8') !== identity) {
      throw new Error('Refresh directory is bound to a different dedicated runtime, port, or source');
    }
    const home = join(dir, 'builder-home');
    for (const path of [runtime.root, home]) {
      await mkdir(path, { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
      if (await realpath(path) !== path) throw new Error('Refresh storage must not be a symlink');
    }
    await watch({ dir, remote: remote.href, pollMs, runtime, env: buildEnvironment(home, env.PATH) });
  } catch (error) {
    if (!controller.signal.aborted || error.name !== 'AbortError') throw error;
  } finally {
    // Do not release supervision ownership if the child has not finished shutting down.
    try {
      await stop(runtime, { exiting: true });
      await unlink(lock);
    } finally {
      await ownership.close();
      process.off('SIGTERM', abort);
      process.off('SIGINT', abort);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(`[refresh] ${error.message}`); process.exitCode = 1; });
}
