#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, extname, join } from 'node:path';

const SESSION_PATTERN = /^fleet-console-e2e-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const POLL_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 100;

function fail(message) {
  process.stderr.write(`close-owned-session: ${message}\n`);
  process.exit(1);
}

function findCommand(name) {
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';')
    : [''];

  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension.toLowerCase()}`);
      try {
        const mode = process.platform === 'win32' ? constants.F_OK : constants.X_OK;
        accessSync(candidate, mode);
        return { path: candidate, shell: process.platform === 'win32' && ['.bat', '.cmd'].includes(extname(candidate).toLowerCase()) };
      } catch {
        // Keep searching PATH.
      }
    }
  }
  return null;
}

function resolveAgentBrowser() {
  const installed = findCommand('agent-browser');
  if (installed) return { ...installed, prefix: [] };

  const npx = findCommand('npx');
  if (npx) return { ...npx, prefix: ['--yes', 'agent-browser'] };

  fail('agent-browser is not installed and the npx fallback is unavailable');
}

function runAgentBrowser(command, args) {
  const result = spawnSync(
    command.path,
    [...command.prefix, ...args],
    {
      encoding: 'utf8',
      shell: command.shell,
      timeout: 10_000,
      windowsHide: true,
    },
  );

  return {
    error: result.error,
    status: result.status,
    stdout: result.stdout || '',
  };
}

function sessionListed(command, session) {
  const result = runAgentBrowser(command, ['session', 'list', '--json']);
  if (result.status !== 0) return null;
  try {
    const sessions = JSON.parse(result.stdout)?.data?.sessions;
    if (!Array.isArray(sessions)) return null;
    return sessions.some(entry => (entry?.name ?? entry?.session ?? entry?.id ?? entry) === session);
  } catch {
    return null;
  }
}

function readRecordedPid(pidFile) {
  if (!existsSync(pidFile)) return null;

  let value;
  try {
    value = readFileSync(pidFile, 'utf8').trim();
  } catch (error) {
    fail(`cannot read owned session PID metadata: ${error.message}`);
  }

  if (!/^[1-9]\d*$/.test(value)) {
    fail('owned session PID metadata is invalid');
  }

  const pid = Number(value);
  if (!Number.isSafeInteger(pid) || pid > 0x7fffffff) {
    fail('owned session PID metadata is outside the process ID range');
  }
  return pid;
}

function pidExists(pid) {
  if (process.platform === 'darwin') {
    const ps = spawnSync('ps', ['-p', String(pid), '-o', 'pid='], { encoding: 'utf8' });
    if (!ps.error && ps.status === 0 && ps.stdout.trim() === String(pid)) return true;
  }
  // A sandbox can block ps even after close removed the daemon. Signal 0
  // only probes existence; permission denied is not evidence of exit.
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

function wait(intervalMs) {
  return new Promise((resolve) => setTimeout(resolve, intervalMs));
}

// The web stale-switch runner passes its agent-browser --session/--profile
// pair. Closing the named daemon does not require opening its profile.
const args = process.argv.slice(2);
const session = args.length === 1 ? args[0]
  : args.length === 4 && args[0] === '--session' && args[2] === '--profile' ? args[1] : '';
if (!SESSION_PATTERN.test(session)) {
  fail('session id must match fleet-console-e2e-[A-Za-z0-9][A-Za-z0-9_-]{0,63}');
}

const command = resolveAgentBrowser();
const pidFile = join(homedir(), '.agent-browser', `${session}.pid`);
const recordedPid = readRecordedPid(pidFile);
if (recordedPid === null && sessionListed(command, session) === false) {
  process.stdout.write(`Session "${session}" is already absent.\n`);
  process.exit(0);
}

const close = runAgentBrowser(command, ['--session', session, 'close']);
const deadline = Date.now() + POLL_TIMEOUT_MS;
for (;;) {
  const listed = sessionListed(command, session);
  const alive = recordedPid !== null && pidExists(recordedPid);
  const closed = listed === null ? recordedPid !== null || close.status === 0 : !listed;
  if (!alive && closed) {
    process.stdout.write(`Closed session "${session}".\n`);
    break;
  }
  if (Date.now() >= deadline) {
    if (alive) fail(`recorded PID ${recordedPid} is still running`);
    if (listed) fail(`session "${session}" is still listed`);
    fail(`close failed (${close.error?.message ?? close.status}) and session list is unavailable`);
  }
  await wait(POLL_INTERVAL_MS);
}
