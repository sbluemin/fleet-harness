import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isolatedLock } from './isolated-lock.mjs';

const wrapper = fileURLToPath(new URL('./isolated-env.mjs', import.meta.url));

test('a fresh run works without session metadata and keeps inherited stores, secrets and canary out', { skip: process.platform === 'win32' }, t => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'isolated-'));
  t.after(() => rmSync(root, { recursive: true }));
  const run = path.join(root, 'run');
  const slot = path.join(run, 'console');
  const env = { PATH: process.env.PATH, FLEET_DATA_DIR: path.join(root, 'other'), ANTHROPIC_API_KEY: 'fixture' };
  const session = path.join(env.FLEET_DATA_DIR, 'session');
  mkdirSync(session, { recursive: true });
  writeFileSync(path.join(session, 'config'), 'private');
  const launch = (...args) => spawnSync(process.execPath, [wrapper, '--run-dir', run, ...args], { encoding: 'utf8', env, cwd: session });
  const settings = ['--set', 'MODE=config', '--set', 'LEVEL=1'];
  const preview = launch('--fresh', '--check', ...settings);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).cwd, run);
  assert.equal(launch('--check', '--set', 'LIST=ok:.claude/x').status, 1);
  const first = launch('--fresh', ...settings, '--', 'node', '-e', `
    const { HOME, FLEET_DATA_DIR, FLEET_CONSOLE_DATA_DIR, CLAUDE_CONFIG_DIR, ANTHROPIC_API_KEY } = process.env;
    console.log(JSON.stringify([HOME, FLEET_DATA_DIR, FLEET_CONSOLE_DATA_DIR, CLAUDE_CONFIG_DIR, !!ANTHROPIC_API_KEY,
      process.cwd(), process.env.MODE, process.env.LEVEL]));
  `);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout), [
    path.join(run, 'home'), path.join(run, 'root'), slot, path.join(run, 'claude'), false, run, 'config', '1',
  ]);
  assert.equal(launch('--fresh', '--check').status, 1);
  symlinkSync(path.join(session, 'config'), path.join(run, 'config'));
  assert.equal(launch('--check', ...settings).status, 1);
  symlinkSync(path.join(session, 'new'), path.join(run, 'output'));
  assert.equal(launch('--check', '--set', 'FILE=output').status, 1);
  symlinkSync(session, path.join(run, 'alias'));
  assert.equal(launch('--check', '--set', `FILE=${run}/alias/../new`).status, 1);
  writeFileSync(path.join(slot, 'console.lock'), JSON.stringify({ pid: process.pid, port: 47470, token: 'fake-secret' }));
  assert.throws(() => isolatedLock(slot), /47470/);
  const stopped = launch('--check');
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /47470/);
  assert.doesNotMatch(stopped.stderr, /fake-secret/);
});
