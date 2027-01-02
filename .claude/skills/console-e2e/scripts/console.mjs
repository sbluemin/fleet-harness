#!/usr/bin/env node
// Managed web host and one-shot clients for the isolated slot. See ../references/setup.md.
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { launchIsolated } from './isolated-env.mjs';
import { openConsole, until } from './seed/lib.mjs';
import { mainCheckoutOf } from './stop-owned-desktop.mjs';

const scripts = fileURLToPath(new URL('.', import.meta.url));
const worktree = path.resolve(scripts, '../../../..');
const fakeLoginUrl = 'https://claude.com/cai/oauth/authorize?code=true&client_id=synthetic-fixture&state=synthetic-fixture';
const usage = `node console.mjs serve [--run-dir DIR] [--skip-login]
node console.mjs login --run-dir DIR
node console.mjs api --run-dir DIR METHOD /api/v1/... [JSON]`;

function newRun() {
  const base = path.join(mainCheckoutOf(worktree), '.fleet');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(path.join(base, 'e2e-'));
}

async function login(api) {
  const route = '/api/v1/quota/claude';
  const start = await api('POST', `${route}/start`, {});
  // Only fake-claude.mjs emits this fixed login page. Never follow a login URL.
  if (!start?.loginId || start.verificationUri !== fakeLoginUrl) {
    throw new Error('Expected fake CLI login. Use console.mjs serve or launch Desktop with --agent-cli fake-auth.');
  }
  const { loginId } = start;
  await api('POST', `${route}/paste`, { loginId, code: 'fixture#only' });
  const status = await until(async () => {
    const result = await api('GET', `${route}/status?loginId=${encodeURIComponent(loginId)}`);
    return result?.state === 'pending' ? null : result;
  }, 30_000, 'fake Claude login');
  if (status.state !== 'signed_in') throw new Error(`Fake login ended in ${status.state}. Check fake-claude/auth-mode and retry login.`);
  return status.state;
}

async function serve(runDir, skipLogin) {
  const cli = path.join(worktree, 'runtime/fleet-console/dist/cli.mjs');
  if (!existsSync(cli)) throw new Error('Build first with pnpm --filter @dotobokuri/fleet-console... build');
  const run = runDir ?? newRun();
  const fake = path.join(scripts, process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.mjs');
  const child = launchIsolated([
    '--run-dir', run, ...(runDir ? [] : ['--fresh']),
    '--set', `CLAUDE_BIN=${fake}`, '--set', `FAKE_CLAUDE_DIR=${path.join(run, 'fake-claude')}`,
    '--set', 'FAKE_CLAUDE_AUTH_MODE=success', '--', 'node', cli, 'serve',
  ]);
  try {
    const client = await until(async () => {
      let current;
      try {
        current = openConsole(path.join(run, 'console'), { timeoutMs: 30_000 });
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ESRCH' || error.message === 'console.lock is not ready') return null;
        throw error;
      }
      if (current.pid !== child.pid) throw new Error('Console already running. Use login or api on this run, or serve a fresh one.');
      // The lock can be visible while the host still answers console_starting.
      const res = await current.request('POST', '/api/v1/commodore/list', '{}');
      const body = await res.text();
      if (res.status === 503 && body.includes('console_starting')) return null;
      if (!res.ok) throw new Error(`Console readiness failed: ${res.status} ${body}`);
      return current;
    }, 60_000, 'Console startup');
    const state = skipLogin ? 'skipped' : await login(client.api);
    console.log(JSON.stringify({ runDir: run, url: `${client.origin}/console/objectives`, login: state }));
  } catch (error) {
    child.kill('SIGTERM');
    throw error;
  }
}

async function main([command, ...args]) {
  if (command === '--help') return console.log(usage);
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { 'run-dir': { type: 'string' }, 'skip-login': { type: 'boolean' } },
  });
  const run = values['run-dir'];
  if (run !== undefined && !path.isAbsolute(run)) throw new Error('Use an absolute --run-dir path.');
  if (command === 'serve' && !positionals.length) return serve(run, values['skip-login']);
  if (!run || values['skip-login']) throw new Error(usage);
  const dir = path.join(run, 'console');
  if (command === 'login' && !positionals.length) {
    console.log(await login(openConsole(dir, { timeoutMs: 30_000 }).api));
    return;
  }
  if (command !== 'api' || positionals.length < 2 || positionals.length > 3) throw new Error(usage);
  const [method, pathname, body] = positionals;
  if (body !== undefined) {
    try { JSON.parse(body); } catch { throw new Error('Pass the JSON body as one quoted argument.'); }
  }
  const res = await openConsole(dir).request(method.toUpperCase(), pathname, body);
  if (!res.ok) {
    process.exitCode = 1;
    console.error(`${method} ${pathname} -> ${res.status}`);
  }
  (res.ok ? process.stdout : process.stderr).write(Buffer.from(await res.arrayBuffer()));
}

main(process.argv.slice(2)).catch(error => {
  console.error(`console: ${error.message}`);
  if (error.code === 'ENOENT' || error.code === 'ESRCH' || error.message === 'fetch failed') {
    console.error('Run node console.mjs serve and pass its runDir to --run-dir.');
  }
  process.exitCode = 1;
});
