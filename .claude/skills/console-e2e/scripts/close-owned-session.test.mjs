import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const close = fileURLToPath(new URL('./close-owned-session.mjs', import.meta.url));

test('close distinguishes a departed daemon from a live one when ps is blocked', { skip: process.platform === 'win32' }, t => {
  const home = mkdtempSync(path.join(tmpdir(), 'session-'));
  t.after(() => rmSync(home, { recursive: true }));
  const session = 'fleet-console-e2e-test';
  const state = path.join(home, '.agent-browser');
  mkdirSync(state);
  writeFileSync(path.join(home, 'ps'), '#!/bin/sh\nexit 126\n', { mode: 0o700 });
  writeFileSync(path.join(home, 'agent-browser'), `#!/bin/sh
if [ "$1" = session ]; then
  printf '%s' '{"data":{"sessions":[]}}'
elif [ "$1 $2 $3" = '--session ${session} close' ]; then
  rm "$HOME/.agent-browser/$2.pid"
else
  exit 2
fi
`, { mode: 0o700 });
  const run = pid => {
    writeFileSync(path.join(state, `${session}.pid`), String(pid));
    return spawnSync(process.execPath, [close, session], {
      env: { HOME: home, PATH: `${home}:/usr/bin:/bin` }, encoding: 'utf8', timeout: 12000,
    });
  };
  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.equal(exited.status, 0);
  const first = run(exited.pid);
  assert.equal(first.status, 0, first.stderr);
  const replacement = run(process.pid);
  assert.equal(replacement.status, 1, replacement.stderr);
  assert.match(replacement.stderr, /still running/);
});
