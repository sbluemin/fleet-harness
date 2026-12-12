// Resolve the listener from the test slot itself. Reading the person's lock to
// build an exclusion list also reads their token and misses the canary slot.
import { readFileSync, realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function isolatedLock(consoleDir) {
  const dir = realpathSync(consoleDir);
  const run = path.dirname(dir);
  const userRoot = path.join(userInfo().homedir, '.fleet');
  if (path.basename(dir) !== 'console' || run === userRoot || run.startsWith(userRoot + path.sep)) {
    throw new Error('use the isolated run’s console directory');
  }
  const file = path.join(dir, 'console.lock');
  if (realpathSync(path.join(run, 'home')) !== path.join(run, 'home') || realpathSync(file) !== file) {
    throw new Error('redirected run directory or lock');
  }
  let lock;
  try {
    lock = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('console.lock is not ready'); // JSON errors can quote the token.
  }
  const { pid, port } = lock;
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(port) || port < 1 || port > 65535 || port === 47470) {
    throw new Error('expected a test Console PID and port, not canary (47470)');
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
  }
  return lock;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { pid, port } = isolatedLock(process.argv[2]);
  console.log(JSON.stringify({ pid, port }));
}
