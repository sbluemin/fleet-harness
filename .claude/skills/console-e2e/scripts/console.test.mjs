import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

test('login never pastes the fixture code into a different CLI login flow', async t => {
  const run = mkdtempSync(path.join(tmpdir(), 'fake-login-'));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  mkdirSync(path.join(run, 'home'));
  mkdirSync(path.join(run, 'console'));
  const routes = [];
  const server = createServer((req, res) => {
    routes.push(req.url);
    req.resume();
    if (routes.length > 1) res.statusCode = 400;
    res.end(JSON.stringify({ loginId: 'test', verificationUri: 'https://claude.com/cai/oauth/authorize?state=other' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  writeFileSync(path.join(run, 'console', 'console.lock'), JSON.stringify({ pid: process.pid, port }));
  const cli = fileURLToPath(new URL('./console.mjs', import.meta.url));
  await assert.rejects(promisify(execFile)(process.execPath, [cli, 'login', '--run-dir', run]), { code: 1 });
  assert.deepEqual(routes, ['/api/v1/quota/claude/start']);
});
