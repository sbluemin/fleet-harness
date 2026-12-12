import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  const launch = (...args) => spawnSync(process.execPath, [wrapper, '--run-dir', run, ...args], { encoding: 'utf8', env });
  const first = launch('--fresh', '--', 'node', '-e', `
    const { HOME, FLEET_DATA_DIR, FLEET_CONSOLE_DATA_DIR, CLAUDE_CONFIG_DIR, ANTHROPIC_API_KEY } = process.env;
    console.log(JSON.stringify([HOME, FLEET_DATA_DIR, FLEET_CONSOLE_DATA_DIR, CLAUDE_CONFIG_DIR, !!ANTHROPIC_API_KEY]));
  `);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout), [path.join(run, 'home'), path.join(run, 'root'), slot, path.join(run, 'claude'), false]);
  assert.equal(launch('--fresh', '--check').status, 1);
  writeFileSync(path.join(slot, 'console.lock'), JSON.stringify({ pid: process.pid, port: 47470, token: 'fake-secret' }));
  assert.throws(() => isolatedLock(slot), /47470/);
  const stopped = launch('--check');
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /47470/);
  assert.doesNotMatch(stopped.stderr, /fake-secret/);
});
