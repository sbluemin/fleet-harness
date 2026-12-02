#!/usr/bin/env node
/**
 * Run one command with an owned HOME and Fleet/Claude state, never the real user's (references/setup.md#keep-the-real-home-out).
 *
 *   node isolated-env.mjs --run-dir <abs-owned-dir> [--fresh] [--canonical-console-dir <checkout>/.fleet/console] [--bin <name|abs-path>]... [--set NAME=VALUE]... [--check] -- <command> [args...]
 *
 * --fresh refuses a run dir that already exists with any entry, so a measurement pass that must start from an empty
 * slot cannot silently reuse an earlier pass's state; pass it on the pass's first call (its --check and its serve).
 * The two records a fresh `e2e-resources.mjs init` writes (this caller's `owner` and the `.e2e-run.json` marker) are not state.
 * It vouches only for the default <run-dir>/console slot, so it is refused together with --canonical-console-dir.
 *
 * --canonical-console-dir sets only FLEET_CONSOLE_DATA_DIR, to that checkout's local slot
 * (<checkout>/.fleet/console). listLocalConsoles reads that lock and no other isolated data dir
 * (core/host/bootstrap/local-consoles.ts, canonicalLockFiles). Omit it for the default
 * <run-dir>/console, which the scan does not list. --set still cannot override the variable.
 * The main checkout is refused, by the same mainCheckoutOf test as desktop-preflight.mjs.
 * cli.mjs serve writes <run-dir>/canonical-console.pid. cli.mjs stop is allowed only when the
 * lock pid equals that record; no record, or a different pid, is refused. Any other command
 * against a live or dead lock is allowed only for that same pid. Do not delete the lock by hand.
 *
 * The child gets a fresh environment, not the caller's: HOME, TMPDIR, FLEET_DATA_DIR, FLEET_CONSOLE_DATA_DIR,
 * FLEET_DESKTOP_DATA_DIR, CLAUDE_CONFIG_DIR and CLAUDE_CODE_TMPDIR point under <run-dir> (home, tmp, root, console, desktop, claude, claude-tmp),
 * except FLEET_CONSOLE_DATA_DIR when --canonical-console-dir is set,
 * plus USER/LOGNAME, LANG, SHELL, TERM and CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1. PATH is a fresh per-call
 * <run-dir>/pathbin/call-*, which links only this Node and this call's --bin (resolved on the caller's PATH), then the
 * system directories; another call on the same run dir never changes it. A Node version
 * manager's directory often holds globally installed agent CLIs, so it is never put on PATH whole; name an agent CLI
 * explicitly with --set CLAUDE_BIN=... instead. A shell the run starts (an agent terminal, `zsh -i`) reads and
 * writes history and startup files under <run-dir>/home.
 *
 * It refuses a run dir, --bin, or --set path (each `:`-separated segment; a relative one resolved against the cwd) inside the real home's
 * agent, Fleet, shell, or credential stores, or inside an inherited Fleet or Claude directory, and refuses `~` in a
 * --set value because nothing expands it. It refuses --set for managed names and credential-like names; the one
 * exception is a known local placeholder (ANTHROPIC_API_KEY=sk-ant-fleet-local), which is not a credential. On macOS
 * and Linux it also refuses a run dir whose <run-dir>/tmp is too long for a Unix socket path (tsx's IPC socket). It
 * refuses a run dir that <run-dir>/owner assigns to another caller. A run dir with no owner is claimed by exclusive
 * create unless its console/console.lock names a live or unreadable PID (judged from the lock's port and pid only,
 * with a signal-0 probe). The caller is the Fleet Objective id
 * (kept when Console restarts the session), else the Claude Code session id, else none, and owner keeps only its hash.
 * The remedy is another run dir name, never stopping or deleting the other run. --check passes the same checks, then
 * prints the plan and runs nothing. Otherwise it records the caller in owner, forwards SIGINT/SIGTERM/SIGHUP, exits
 * with the child's status, and
 * prints which entries appeared in the owned home. It does not isolate the macOS Keychain, launchd session keys, or
 * network access.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { constants, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainCheckoutOf } from './stop-owned-desktop.mjs';

// State and credential stores only: executables legitimately live under ~/.local or a version manager's directory.
const PROTECTED_HOME_ENTRIES = [
  '.claude', '.claude.json', '.fleet', '.codex', '.agent-browser', '.config', '.ssh', '.gnupg',
  '.aws', '.docker', '.kube', '.netrc', '.npmrc', '.gitconfig', '.git-credentials',
  'Library/Keychains', 'Library/Application Support',
  '.zsh_history', '.zsh_sessions', '.zshrc', '.zshenv', '.zprofile', '.zlogin',
  '.bash_history', '.bash_sessions', '.bashrc', '.bash_profile', '.profile', '.history',
];
const MANAGED = ['HOME', 'TMPDIR', 'FLEET_DATA_DIR', 'FLEET_CONSOLE_DATA_DIR', 'FLEET_CONSOLE_DIR', 'FLEET_DESKTOP_DATA_DIR',
  'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_TMPDIR', 'PATH', 'USER', 'LOGNAME', 'ZDOTDIR', 'HISTFILE', 'INIT_CWD'];
const REFUSED_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL|COOKIE|SESSION_ACCESS|^ANTHROPIC_|^OPENAI_|^AWS_|^CLAUDE_SECURESTORAGE_CONFIG_DIR$|^CLAUDE_CODE_CHILD_SESSION$|^CLAUDE_CODE_SESSION_ID$|^FLEET_CONSOLE_WORKSPACE_SESSION_ID$|^FLEET_CONSOLE_SESSION_ID$|^SSH_AUTH_SOCK$/i;
// Fixed, publicly documented local placeholders. Anything else under a credential-like name is refused.
const PLACEHOLDERS = { ANTHROPIC_API_KEY: 'sk-ant-fleet-local' };
const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
const OWNED_DIRS = ['home', 'tmp', 'root', 'console', 'desktop', 'claude', 'claude-tmp', 'pathbin'];

function fail(message) {
  process.stderr.write(`isolated-env: ${message}\n`);
  process.exit(1);
}

/** Resolve symlinks of the longest existing prefix, so a link into a protected store is caught before it exists. */
function resolveReal(target) {
  let existing = target;
  const rest = [];
  while (!existsSync(existing)) {
    rest.unshift(path.basename(existing));
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  return path.join(realpathSync(existing), ...rest);
}

function inside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function findOnPath(name) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Keep searching PATH.
    }
  }
  return null;
}

/** A non-secret caller identity that survives a session resume; Fleet session id takes precedence over standalone Claude Code. */
export function callerIdentity(env = process.env) {
  const fleet = typeof env.FLEET_CONSOLE_WORKSPACE_SESSION_ID === 'string'
    ? env.FLEET_CONSOLE_WORKSPACE_SESSION_ID.trim()
    : '';
  if (fleet) return `fleet:${fleet}`;
  const claude = typeof env.CLAUDE_CODE_SESSION_ID === 'string'
    ? env.CLAUDE_CODE_SESSION_ID.trim()
    : '';
  if (claude) return `claude:${claude}`;
  return null;
}

/** Short hash of the caller identity, stored in run-dir owner and receipt creator. */
export function callerHash(env = process.env) {
  return createHash('sha256').update(callerIdentity(env) ?? 'none').digest('hex').slice(0, 16);
}

/** Lock state from its port and pid only (references/setup.md#read-the-lock-without-the-token) and a signal-0 probe. */
function readRecordedSlotPid(runDir) {
  try {
    const pid = Number(readFileSync(path.join(runDir, 'canonical-console.pid'), 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function lockState(lockPath) {
  if (!existsSync(lockPath)) return { state: 'none' };
  let pid;
  try {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    if (!lock.port || !Number.isInteger(lock.pid) || lock.pid <= 0) throw 0;
    pid = lock.pid;
  } catch {
    return { state: 'unreadable' }; // Mid-write or foreign; never quote the body.
  }
  try {
    process.kill(pid, 0);
    return { state: 'live', pid };
  } catch (error) {
    return error.code === 'ESRCH' ? { state: 'dead', pid } : { state: 'live', pid };
  }
}

/**
 * An empty run dir, or one holding only the two records `e2e-resources.mjs init` writes: a regular `owner` file naming this
 * caller and the `.e2e-run.json` marker with its fixed shape. Any other entry, a symlink, another caller's owner, or a
 * malformed marker still means an earlier run, so --fresh keeps refusing it. An empty `serve.log` (the handoff's shell
 * redirect, opened before this wrapper runs) is the one other entry allowed.
 */
function holdsOnlyInitRecords(runDir, caller) {
  let names;
  try { names = readdirSync(runDir); } catch { return false; }
  for (const name of names) {
    if (name !== 'owner' && name !== '.e2e-run.json' && name !== 'serve.log') return false;
    let stat;
    try { stat = lstatSync(path.join(runDir, name)); } catch { return false; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== userInfo().uid || stat.size > 4096) return false;
    if (name === 'serve.log') {
      // The shell creates the handoff's redirect target before this wrapper starts; it is state only once it holds output.
      if (stat.size !== 0) return false;
      continue;
    }
    let body;
    try { body = readFileSync(path.join(runDir, name), 'utf8'); } catch { return false; }
    if (name === 'owner') {
      if (body.trim() !== caller) return false;
    } else {
      try {
        const marker = JSON.parse(body);
        if (marker.schema !== 1 || !/^[0-9a-f]{32}$/.test(marker.runId) || !/^[0-9a-f]{64}$/.test(marker.nonce) || Object.keys(marker).length !== 3) return false;
      } catch { return false; }
    }
  }
  return true;
}

const RECLAIM_FLAG = '.e2e-reclaiming';

/**
 * `e2e-resources.mjs reclaim --apply` writes <run-dir>/.e2e-reclaiming (its pid and a nonce) before it judges the run. A run
 * dir under an active reclaim, or one whose claim cannot be read, refuses every command, and so does the re-read after this
 * call records its own `.e2e-active.<pid>`: one of the two writers always sees the other. A claim whose process is gone is stale.
 */
function reclaimInProgress(runDir) {
  const file = path.join(runDir, RECLAIM_FLAG);
  let stat;
  try { stat = lstatSync(file); } catch (error) { return error.code !== 'ENOENT'; }
  if (!stat.isFile() || stat.uid !== userInfo().uid || stat.size > 4096) return true;
  try {
    const pid = JSON.parse(readFileSync(file, 'utf8')).pid;
    if (!Number.isInteger(pid) || pid <= 0) return true;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code !== 'ESRCH';
    }
  } catch {
    return true;
  }
}

function parseArgs(argv) {
  const separator = argv.indexOf('--');
  const flags = separator === -1 ? argv : argv.slice(0, separator);
  const command = separator === -1 ? [] : argv.slice(separator + 1);
  const options = { bins: [], sets: [], check: false, fresh: false, canonicalConsoleDir: null };
  for (let i = 0; i < flags.length; i += 1) {
    const flag = flags[i];
    if (flag === '--check') { options.check = true; continue; }
    if (flag === '--fresh') { options.fresh = true; continue; }
    const value = flags[i + 1];
    if (value === undefined) fail(`${flag} needs a value`);
    if (flag === '--run-dir') options.runDir = value;
    else if (flag === '--canonical-console-dir') options.canonicalConsoleDir = value;
    else if (flag === '--bin') options.bins.push(value);
    else if (flag === '--set') options.sets.push(value);
    else fail(`unknown flag ${JSON.stringify(flag)}`);
    i += 1;
  }
  if (!options.runDir) fail('--run-dir is required');
  if (options.fresh && options.canonicalConsoleDir) {
    fail('--fresh checks only the default <run-dir>/console slot; it cannot vouch for --canonical-console-dir, so do not combine them (references/setup.md#isolate-the-console)');
  }
  if (command.length === 0 && !options.check) fail('expected -- <command> [args...]');
  return { options, command };
}

function main() {
  const { options, command } = parseArgs(process.argv.slice(2));
  const realHome = realpathSync(userInfo().homedir);
  const forbidden = [
    // dotfile 관리자가 ~/.config·~/.claude를 심볼릭 링크로 두면 후보만 realpath해서는 비교가 빗나가므로 보호 경로도 해석한다.
    ...PROTECTED_HOME_ENTRIES.map((entry) => resolveReal(path.join(realHome, entry))),
    ...['FLEET_DATA_DIR', 'FLEET_CONSOLE_DATA_DIR', 'FLEET_CONSOLE_DIR', 'FLEET_DESKTOP_DATA_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_TMPDIR']
      .map((name) => process.env[name]).filter((value) => value && path.isAbsolute(value)).map(resolveReal),
  ];
  const checkPath = (label, value) => {
    if (!path.isAbsolute(value)) fail(`${label} must be an absolute path`);
    const real = resolveReal(value);
    const hit = forbidden.find((root) => inside(real, root));
    if (hit) fail(`${label} resolves inside a protected or inherited store (${hit}); use an owned scratch directory`);
    return real;
  };
  // A value can carry several paths (`a:b`) or a relative one the child resolves against this cwd.
  const checkSetValue = (name, value) => {
    for (const segment of value.split(path.delimiter)) {
      if (segment.startsWith('~')) fail(`--set ${name} contains "~", which nothing expands; pass an absolute owned path`);
      // The child runs in this cwd, so a bare relative segment such as `.claude/x` names a path there too.
      if (segment) checkPath(`--set ${name}`, path.resolve(segment));
    }
  };

  const runDir = checkPath('--run-dir', options.runDir);
  if (inside(realHome, runDir)) fail('--run-dir must not be the real home or one of its ancestors');
  const owned = Object.fromEntries(OWNED_DIRS.map((name) => [name, path.join(runDir, name)]));
  let consoleDataDir = owned.console;
  if (options.canonicalConsoleDir) {
    consoleDataDir = checkPath('--canonical-console-dir', options.canonicalConsoleDir);
    const fleetDir = path.dirname(consoleDataDir);
    const checkout = path.dirname(fleetDir);
    if (path.basename(consoleDataDir) !== 'console' || path.basename(fleetDir) !== '.fleet'
        || !existsSync(path.join(checkout, 'runtime', 'fleet-console', 'package.json'))) {
      fail('--canonical-console-dir must be <checkout>/.fleet/console, the local slot listLocalConsoles reads for that checkout (references/remote-access-testing.md#desktop-shell)');
    }
    let checkoutReal;
    try { checkoutReal = realpathSync(checkout); } catch { fail('--canonical-console-dir checkout is not readable'); }
    let mainCheckout = null;
    try { mainCheckout = mainCheckoutOf(checkoutReal); } catch { fail('--canonical-console-dir: cannot resolve the main checkout; refusing'); }
    if (mainCheckout === checkoutReal) fail('--canonical-console-dir is the main checkout; that slot belongs to the user (references/remote-access-testing.md#desktop-shell)');
    const slot = lockState(path.join(consoleDataDir, 'console.lock'));
    const cliArg = (name) => command.some((arg, index) => path.basename(arg) === 'cli.mjs' && command[index + 1] === name);
    const startingServe = cliArg('serve');
    const stopping = cliArg('stop');
    const recorded = readRecordedSlotPid(runDir);
    if (slot.state === 'unreadable') fail('--canonical-console-dir lock is unreadable; leave it');
    if (startingServe) {
      if (slot.state === 'live') fail(`--canonical-console-dir has a live Console (pid ${slot.pid}); do not stop a Console this run did not start`);
      if (slot.state === 'dead') fail('--canonical-console-dir has a dead lock. Run cli.mjs stop with the same --run-dir and --canonical-console-dir; do not delete the lock by hand (references/setup.md#restart-after-a-forced-kill)');
    } else if (stopping) {
      if (recorded === null || slot.pid !== recorded) fail('--canonical-console-dir stop refused: this run-dir has no matching pid record. Do not stop a Console this run did not start');
    } else if ((slot.state === 'live' || slot.state === 'dead') && (recorded === null || slot.pid !== recorded)) {
      fail('--canonical-console-dir is not the Console this run-dir started; refusing');
    } else if (slot.state === 'dead') {
      fail('--canonical-console-dir has a dead lock. Run cli.mjs stop with the same --run-dir and --canonical-console-dir; do not delete the lock by hand (references/setup.md#restart-after-a-forced-kill)');
    }
  }
  // tsx listens on $TMPDIR/tsx-<uid>/<pid>.pipe; past sun_path the kernel truncates silently and concurrent tsx collide.
  const sunPath = { darwin: 103, linux: 107 }[process.platform];
  const socket = path.join(owned.tmp, `tsx-${userInfo().uid}`, '9999999.pipe');
  if (sunPath && Buffer.byteLength(socket) > sunPath) {
    fail(`--run-dir is too long: its tsx socket path needs ${Buffer.byteLength(socket)} bytes, the limit is ${sunPath}; shorten it by ${Buffer.byteLength(socket) - sunPath}, e.g. <repo-root>/.fleet/e2e-<role>-<short-id> (references/setup.md#isolate-the-console)`);
  }

  const links = { node: process.execPath };
  for (const bin of options.bins) {
    const bare = !path.isAbsolute(bin) && path.basename(bin) === bin;
    const source = bare ? findOnPath(bin) : bin;
    if (!source || !path.isAbsolute(source) || !existsSync(source)) {
      fail(`--bin ${JSON.stringify(bin)} is not an executable name on PATH or an existing absolute path`);
    }
    links[path.basename(source)] = checkPath(`--bin ${bin}`, source);
  }

  const env = {
    HOME: owned.home,
    TMPDIR: owned.tmp,
    USER: userInfo().username,
    LOGNAME: userInfo().username,
    LANG: process.env.LANG || 'en_US.UTF-8',
    SHELL: process.env.SHELL || '/bin/zsh',
    TERM: process.env.TERM || 'xterm-256color',
    PATH: [path.join(owned.pathbin, 'call-<per-call>'), ...SYSTEM_PATH].join(path.delimiter),
    FLEET_DATA_DIR: owned.root,
    FLEET_CONSOLE_DATA_DIR: consoleDataDir,
    FLEET_DESKTOP_DATA_DIR: owned.desktop,
    CLAUDE_CONFIG_DIR: owned.claude,
    CLAUDE_CODE_TMPDIR: owned['claude-tmp'],
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  const setNames = [];
  for (const assignment of options.sets) {
    const eq = assignment.indexOf('=');
    if (eq < 1) fail(`--set expects NAME=VALUE, got ${JSON.stringify(assignment.split('=')[0])}`);
    const name = assignment.slice(0, eq);
    const value = assignment.slice(eq + 1);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(`invalid variable name ${JSON.stringify(name)}`);
    if (MANAGED.includes(name)) fail(`${name} is managed by isolated-env; it cannot be overridden`);
    if (REFUSED_NAME.test(name) && PLACEHOLDERS[name] !== value) {
      fail(`${name} looks like a credential or session handle; it is never forwarded${name in PLACEHOLDERS ? ` (only the local placeholder ${PLACEHOLDERS[name]} is allowed)` : ''}`);
    }
    checkSetValue(name, value);
    env[name] = value;
    setNames.push(name);
  }

  // A run dir belongs to the caller recorded in owner. Another caller may claim it only when it has no owner and no
  // live lock; anything else is another session's run, even after that session's Console exited.
  const ownerPath = path.join(runDir, 'owner');
  const lockPath = path.join(owned.console, 'console.lock');
  const caller = callerHash();
  const readOwner = () => {
    try { return readFileSync(ownerPath, 'utf8').trim(); } catch (error) { return error.code === 'ENOENT' ? null : ''; }
  };
  const judge = () => {
    const owner = readOwner();
    if (owner === caller) return 'own';
    const lock = lockState(lockPath);
    if (owner === null && (lock.state === 'none' || lock.state === 'dead')) return 'claim';
    return fail(`this --run-dir belongs to another session${lock.state === 'live' ? ` whose Console is running (pid ${lock.pid})` : ''}. Choose a different run directory name, e.g. <repo-root>/.fleet/e2e-<role>-<short-id>; do not stop that Console or delete its directory (references/setup.md#isolate-the-console)`);
  };
  let verdict = judge();
  if (options.fresh && existsSync(runDir) && !holdsOnlyInitRecords(runDir, caller)) {
    fail('--fresh: this --run-dir already holds an earlier run; choose a new run directory name for this pass instead of reusing or emptying it (references/setup.md#isolate-the-console)');
  }

  const plan = {
    runDir,
    owned,
    pathbin: Object.fromEntries(Object.entries(links)),
    path: env.PATH,
    shell: env.SHELL,
    set: setNames,
    command: command.length ? path.basename(command[0]) : null,
    consoleDataDir,
  };
  if (options.check) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    return;
  }

  if (reclaimInProgress(runDir)) fail('this --run-dir is being reclaimed (e2e-resources.mjs reclaim holds .e2e-reclaiming); do not start anything in it, choose another run directory name');
  for (const dir of Object.values(owned)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (consoleDataDir !== owned.console) mkdirSync(consoleDataDir, { recursive: true, mode: 0o700 });
  // Claim exclusively, so of two sessions entering an ownerless run dir together exactly one owns it; the loser
  // re-judges and is refused.
  if (verdict === 'claim') {
    try {
      writeFileSync(ownerPath, `${caller}\n`, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // judge() refuses the winner's run dir; only an owner record removed in between gets here.
      if (judge() !== 'own') fail('this --run-dir lost its owner record while being claimed; choose a different run directory name (references/setup.md#isolate-the-console)');
    }
  }
  // Record this call as active so a reclaim sees it, then re-read the reclaim claim: whichever wrote second sees the other.
  const activePath = path.join(runDir, `.e2e-active.${process.pid}`);
  try { writeFileSync(activePath, `${process.pid}\n`, { flag: 'wx', mode: 0o600 }); }
  catch (error) { fail(`could not claim this wrapper invocation (${error.code ?? 'error'}); nothing started`); }
  const dropActive = () => rmSync(activePath, { force: true });
  // Only a known pre-spawn refusal or an observed child outcome clears the active marker.
  if (reclaimInProgress(runDir)) {
    dropActive();
    fail('this --run-dir is being reclaimed (e2e-resources.mjs reclaim holds .e2e-reclaiming); do not start anything in it, choose another run directory name');
  }
  // Per call: a shared pathbin would let one call's --bin claude reach a fake-only host started earlier on this run.
  const callBin = mkdtempSync(path.join(owned.pathbin, 'call-'));
  for (const [name, source] of Object.entries(links)) symlinkSync(source, path.join(callBin, name));
  env.PATH = [callBin, ...SYSTEM_PATH].join(path.delimiter);
  const before = new Set(readdirSync(owned.home));
  process.stderr.write(`isolated-env: HOME=${owned.home} bins=[${Object.keys(links).join(',')}] set=[${setNames.join(',')}] running ${plan.command}\n`);
  const child = spawn(command[0], command.slice(1), { env, stdio: 'inherit' });
  if (options.canonicalConsoleDir && command.some((arg, index) => path.basename(arg) === 'cli.mjs' && command[index + 1] === 'serve') && child.pid) {
    writeFileSync(path.join(runDir, 'canonical-console.pid'), `${child.pid}\n`, { mode: 0o600 });
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  const dropCallBin = () => rmSync(callBin, { recursive: true, force: true });
  child.on('error', (error) => {
    if (child.pid === undefined) { dropCallBin(); dropActive(); }
    fail(`cannot start ${plan.command}: ${error.message}`);
  });
  child.on('exit', (code, signal) => {
    dropCallBin();
    dropActive();
    const appeared = readdirSync(owned.home).filter((entry) => !before.has(entry));
    process.stderr.write(`isolated-env: ${plan.command} exited ${signal ?? code}; new entries in owned home: [${appeared.join(', ')}]\n`);
    process.exit(code ?? 128 + (constants.signals[signal] ?? 0));
  });
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) main();
