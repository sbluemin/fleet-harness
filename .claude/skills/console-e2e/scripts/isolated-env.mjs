#!/usr/bin/env node
// Launch with private Fleet, Claude, home and temporary directories. See references/setup.md.
// --check prints the layout without starting a process. --fresh detects accidental state reuse.

import { spawn } from 'node:child_process';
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
function resolveReal(target, label) {
  let existing = target;
  const rest = [];
  while (!existsSync(existing)) {
    // A write through a dangling link can create its target in a protected store.
    if (label) {
      try {
        if (lstatSync(existing, { throwIfNoEntry: false })?.isSymbolicLink()) {
          fail(`${label} contains an unresolved link; use an absolute owned path`);
        }
      } catch (error) {
        // A long scalar or a non-directory prefix cannot be opened as a path.
        if (error.code !== 'ENAMETOOLONG' && error.code !== 'ENOTDIR') fail(`cannot verify ${label}`);
      }
    }
    rest.unshift(path.basename(existing));
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  return path.join(realpathSync.native(existing), ...rest);
}

function inside(child, parent) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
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

function isFresh(runDir) {
  return readdirSync(runDir).every(name => {
    // Redirection opens the log before this process starts.
    if (name !== 'serve.log') return false;
    const log = lstatSync(path.join(runDir, name));
    return log.isFile() && log.size === 0;
  });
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

// Own the CLI process until the child exits, including signal forwarding and cleanup.
export function launchIsolated(argv) {
  const { options, command } = parseArgs(argv);
  const realHome = realpathSync(userInfo().homedir);
  const forbidden = [
    // dotfile 관리자가 ~/.config·~/.claude를 심볼릭 링크로 두면 후보만 realpath해서는 비교가 빗나가므로 보호 경로도 해석한다.
    ...PROTECTED_HOME_ENTRIES.map((entry) => resolveReal(path.join(realHome, entry))),
    ...['FLEET_DATA_DIR', 'FLEET_CONSOLE_DATA_DIR', 'FLEET_CONSOLE_DIR', 'FLEET_DESKTOP_DATA_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_TMPDIR']
      .map((name) => process.env[name]).filter((value) => value && path.isAbsolute(value)).map((value) => resolveReal(value)),
  ];
  const protectedStore = (real) => forbidden.find((root) => inside(real, root));
  const checkPath = (label, value) => {
    if (!path.isAbsolute(value)) fail(`${label} must be an absolute path`);
    const real = resolveReal(value, label);
    const hit = protectedStore(real);
    if (hit) fail(`${label} resolves inside a protected or inherited store (${hit}); use an absolute path in an owned scratch directory`);
    return real;
  };
  const runDir = checkPath('--run-dir', options.runDir);
  if (inside(realHome, runDir)) fail('--run-dir must not be the real home or one of its ancestors');
  const caller = realpathSync(process.cwd());
  const cwd = protectedStore(caller) ? runDir : caller;
  const checkSegment = (label, base, segment) => {
    const absolute = path.isAbsolute(segment) ? segment : `${base}${path.sep}${segment}`;
    const normalized = path.resolve(absolute);
    // A child may normalize first or pass the value straight to open(2).
    // In the latter case the OS follows a symlink before processing "..".
    checkPath(label, normalized);
    if (absolute !== normalized && absolute.split(path.sep).includes('..')) checkPath(label, absolute);
  };
  const checkSetValue = (name, value) => {
    for (const segment of value.split(path.delimiter)) {
      if (!segment) continue;
      if (segment.startsWith('~')) fail(`--set ${name} contains "~", which nothing expands; pass an absolute owned path`);
      // Keep explicit relative paths subject to the original check. A bare value
      // like "config" can only open a namesake (including a link) in the child's cwd.
      const relativePath = segment === '.' || segment === '..' || segment !== path.basename(segment);
      if (cwd !== caller && !path.isAbsolute(segment) && relativePath) {
        checkSegment(`--set ${name} relative to the protected current directory`, caller, segment);
      }
      checkSegment(`--set ${name}`, cwd, segment);
    }
  };

  const owned = Object.fromEntries(OWNED_DIRS.map((name) => [name, path.join(runDir, name)]));
  let consoleDataDir = owned.console;
  if (options.canonicalConsoleDir) {
    consoleDataDir = checkPath('--canonical-console-dir', options.canonicalConsoleDir);
    const fleetDir = path.dirname(consoleDataDir);
    const checkout = path.dirname(fleetDir);
    if (path.basename(consoleDataDir) !== 'console' || path.basename(fleetDir) !== '.fleet'
        || !existsSync(path.join(checkout, 'runtime', 'fleet-console', 'package.json'))) {
      fail('--canonical-console-dir must be <checkout>/.fleet/console, the local slot for that checkout (references/remote-access-testing.md#desktop-shell)');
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

  for (const dir of Object.values(owned)) {
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) fail(`run directory contains a redirected slot: ${dir}`);
  }
  if (options.fresh && existsSync(runDir) && !isFresh(runDir)) fail('--fresh: use a new run directory');
  const lock = path.join(consoleDataDir, 'console.lock');
  if (lstatSync(lock, { throwIfNoEntry: false })?.isSymbolicLink()) fail('redirected console.lock');
  if (existsSync(lock)) {
    try {
      if (Number(JSON.parse(readFileSync(lock, 'utf8')).port) === 47470) fail('47470 is the canary Console');
    } catch { /* Empty locks are a Desktop recovery fixture. */ }
  }

  const plan = {
    runDir,
    cwd,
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

  for (const dir of Object.values(owned)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (consoleDataDir !== owned.console) mkdirSync(consoleDataDir, { recursive: true, mode: 0o700 });
  // Per call: a shared pathbin would let one call's --bin claude reach a fake-only host started earlier on this run.
  const callBin = mkdtempSync(path.join(owned.pathbin, 'call-'));
  for (const [name, source] of Object.entries(links)) symlinkSync(source, path.join(callBin, name));
  env.PATH = [callBin, ...SYSTEM_PATH].join(path.delimiter);
  const before = new Set(readdirSync(owned.home));
  if (cwd !== caller) process.stderr.write('isolated-env: protected current directory; running in --run-dir. Use absolute script paths.\n');
  process.stderr.write(`isolated-env: HOME=${owned.home} bins=[${Object.keys(links).join(',')}] set=[${setNames.join(',')}] running ${plan.command}\n`);
  const child = spawn(command[0], command.slice(1), { cwd, env, stdio: 'inherit' });
  if (options.canonicalConsoleDir && command.some((arg, index) => path.basename(arg) === 'cli.mjs' && command[index + 1] === 'serve') && child.pid) {
    writeFileSync(path.join(runDir, 'canonical-console.pid'), `${child.pid}\n`, { mode: 0o600 });
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  const dropCallBin = () => rmSync(callBin, { recursive: true, force: true });
  child.on('error', (error) => {
    if (child.pid === undefined) dropCallBin();
    fail(`cannot start ${plan.command}: ${error.message}`);
  });
  child.on('exit', (code, signal) => {
    dropCallBin();
    const appeared = readdirSync(owned.home).filter((entry) => !before.has(entry));
    process.stderr.write(`isolated-env: ${plan.command} exited ${signal ?? code}; new entries in owned home: [${appeared.join(', ')}]\n`);
    process.exit(process.exitCode || (code ?? 128 + (constants.signals[signal] ?? 0)));
  });
  return child;
}

if (import.meta.main ?? (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  launchIsolated(process.argv.slice(2));
}
