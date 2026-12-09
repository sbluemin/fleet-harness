import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

// One public supervisor scenario: reject a broken build without interrupting
// the active child; restore it after a startup failure; then accept a good tip.
test('canary refresh preserves the active process and slot through failed candidates', {
  skip: process.platform === 'win32', timeout: 30_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'canary-refresh-'));
  const src = join(root, 'source');
  const slot = join(root, 'console');
  const bins = join(root, 'bin');
  let proc;
  let exited;
  let log = '';
  try {
    await Promise.all([src, slot, bins, 'home', 'fleet', 'desktop', 'claude'].map((p) => mkdir(p.startsWith(root) ? p : join(root, p))));
    const git = (...args) => execFileSync('git', ['-C', src, ...args], {
      encoding: 'utf8', env: { PATH: process.env.PATH, HOME: join(root, 'home'), GIT_CONFIG_NOSYSTEM: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    git('init', '--initial-branch=canary');
    git('config', 'user.name', 'Refresh fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    const revision = async (kind) => {
      await writeFile(join(src, 'kind'), kind);
      git('add', '.');
      git('commit', '-m', kind);
      return git('rev-parse', 'HEAD');
    };
    await writeFile(join(src, 'fixture.mjs'), `
      import { createServer } from 'node:http';
      import { readFile } from 'node:fs/promises';
      import { basename } from 'node:path';
      const kind = await readFile('kind', 'utf8');
      if (kind === 'fail-start') process.exit(7);
      const server = createServer(async (req, res) => {
        if (req.headers.authorization || req.headers.cookie) throw Error('test probe must not authenticate');
        if (req.url === '/fixture') { res.end(JSON.stringify({ pid: process.pid, kind, slot: process.env.FLEET_CONSOLE_DATA_DIR })); return; }
        try { res.end(await readFile('runtime/fleet-console/dist/client/assets/' + basename(req.url))); }
        catch { res.writeHead(404).end(); }
      });
      process.on('SIGTERM', () => { server.close(); server.closeAllConnections(); });
      server.listen(Number(process.env.FLEET_CONSOLE_RESUME_PORT), '127.0.0.1');
    `);
    await writeFile(join(bins, 'pnpm'), `#!/bin/sh
      test -z "$ANTHROPIC_API_KEY" || exit 8
      kind=$(/bin/cat kind)
      test "$kind" != fail-build || exit 9
      if [ "$kind" = stall-install ]; then
        if [ "$1" = install ]; then
          printf 'install stalled\\n'
          /bin/sleep 8
        else
          printf 'build ran after shutdown\\n'
        fi
      fi
      if [ "$1" = --filter ]; then
        dst=runtime/fleet-console/dist
        mkdir -p "$dst/client/assets"
        cp fixture.mjs "$dst/cli.mjs"
        printf '%s' fixture > "$dst/client/index.html"
      fi
    `, { mode: 0o700 });
    const active = await revision('first');
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const { port } = socket.address();
    await new Promise((ok, reject) => socket.close((error) => error ? reject(error) : ok()));
    const endpoint = `http://127.0.0.1:${port}/fixture`;
    const roster = JSON.stringify(Array.from({ length: 18 }, (_, index) => ({ id: index + 1 })));
    const visits = JSON.stringify([{ id: 1, visited: true }]);
    await writeFile(join(slot, 'world-roster.json'), roster);
    await writeFile(join(slot, 'visits.json'), visits);
    proc = spawn(process.execPath, [fileURLToPath(new URL('./canary-console-refresh.mjs', import.meta.url)),
      '--refresh-dir', join(root, 'refresh'), '--remote', pathToFileURL(src).href, '--port', String(port), '--poll-ms', '1000'], {
      env: {
        PATH: [bins, dirname(process.execPath), process.env.PATH].join(delimiter), HOME: join(root, 'home'),
        FLEET_DATA_DIR: join(root, 'fleet'), FLEET_CONSOLE_DATA_DIR: slot, FLEET_DESKTOP_DATA_DIR: join(root, 'desktop'),
        CLAUDE_CONFIG_DIR: join(root, 'claude'), ANTHROPIC_API_KEY: 'fake-do-not-propagate',
      }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    exited = once(proc, 'close');
    for (const stream of [proc.stdout, proc.stderr]) stream.on('data', (chunk) => { log += chunk; });
    async function expectEvent(event, sha) {
      const expected = `"event":"${event}","sha":"${sha}"`;
      const until = Date.now() + 8_000;
      while (!log.includes(expected) && proc.exitCode === null && Date.now() < until) await delay(40);
      assert.ok(log.includes(expected), log);
    }
    const current = async () => (await fetch(endpoint, { signal: AbortSignal.timeout(2000) })).json();
    await expectEvent('activated', active);
    const first = await current();
    await expectEvent('build-rejected', await revision('fail-build'));
    assert.deepEqual(await current(), first);
    await expectEvent('start-rejected', await revision('fail-start'));
    await expectEvent('rolled-back', active);
    assert.notEqual((await current()).pid, first.pid);
    assert.equal((await current()).kind, 'first');
    await expectEvent('activated', await revision('next'));
    assert.deepEqual(await current(), { pid: (await current()).pid, kind: 'next', slot });
    assert.equal(await readFile(join(slot, 'world-roster.json'), 'utf8'), roster);
    assert.equal(await readFile(join(slot, 'visits.json'), 'utf8'), visits);
    await revision('stall-install');
    const until = Date.now() + 6_000;
    while (!log.includes('install stalled') && proc.exitCode === null && Date.now() < until) await delay(40);
    assert.ok(log.includes('install stalled'), log);
    proc.kill('SIGTERM');
    const timeout = new AbortController();
    try {
      assert.deepEqual(await Promise.race([exited, delay(4_000, 'shutdown stalled', { signal: timeout.signal })]), [0, null], log);
    } finally {
      timeout.abort();
    }
    assert.doesNotMatch(log, /build ran after shutdown/);
    await assert.rejects(current());
    await assert.rejects(readFile(join(root, 'refresh', 'refresh.lock')), { code: 'ENOENT' });
    const state = JSON.parse(await readFile(join(root, 'refresh', 'state.json'), 'utf8'));
    assert.equal(state.rejected, null);
  } finally {
    if (proc?.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGTERM');
      await exited;
    }
    await rm(root, { recursive: true, force: true });
  }
});
