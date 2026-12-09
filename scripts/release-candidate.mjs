import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, release } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const SHA = /^[0-9a-f]{40}$/;
const REPO = 'sbluemin/fleet-harness';
const LOCAL_STEPS = [
  ['pnpm', ['build']],
  ['pnpm', ['typecheck']],
  ['pnpm', ['test']],
  [process.execPath, ['scripts/compile-changelog-fragments.mjs', '--check', '--allow-empty']],
];
const LOCAL_SCHEMA = 1;
const CANARY_CHECKS = [
  'scripts-tests.yml',
  'core-boundary.yml',
  'canary-screen.yml',
  'workspace-verify.yml',
];

// A green older run cannot hide a newer failing, unfinished or cancelled run.
export function latestCheck(runs, sha, events, branch = 'canary') {
  const run = runs.filter((r) => r.head_sha === sha && r.head_branch === branch && events.includes(r.event))
    .sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt)[0];
  if (!run) return { state: 'missing' };
  return {
    state: run.status === 'completed' ? run.conclusion ?? 'unknown' : 'pending',
    id: run.id,
    attempt: run.run_attempt,
    url: run.html_url,
    updatedAt: run.updated_at,
  };
}

// Read-only gate for the existing, already-authorized operator path. This module
// cannot publish. Re-read both refs even when all evidence was already ready.
export async function assessCandidate({ requestedSha, intendedSha, readRefs, includes, readChecks }) {
  if (!SHA.test(requestedSha) || !SHA.test(intendedSha)) throw new Error('Expected two full commit SHAs');
  const start = await readRefs();
  for (const sha of new Set([requestedSha, intendedSha])) {
    if (await includes(start.main, sha)) return { state: 'already-in-main', sha };
  }
  if (start.canary !== intendedSha) return { state: 'canary-changed', canary: start.canary };
  if (!await includes(intendedSha, start.main)) return { state: 'not-fast-forward', main: start.main };

  const checks = await readChecks(intendedSha);
  const end = await readRefs();
  if (start.main !== end.main || start.canary !== end.canary) {
    for (const sha of new Set([requestedSha, intendedSha])) {
      if (await includes(end.main, sha)) return { state: 'already-in-main', sha };
    }
    return { state: 'refs-changed', ...end };
  }
  if (!checks.length || checks.some((check) => check.state !== 'success')) {
    return { state: 'not-verified', sha: intendedSha, checks };
  }
  return { state: 'verified', sha: intendedSha, main: end.main, checks };
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function readRefs() {
  const rows = git('ls-remote', '--refs', 'origin', 'refs/heads/canary', 'refs/heads/main');
  const byRef = Object.fromEntries(rows.split('\n').map((row) => row.split('\t').reverse()));
  const canary = byRef['refs/heads/canary'];
  const main = byRef['refs/heads/main'];
  if (!SHA.test(main) || !SHA.test(canary)) throw new Error('Could not read exact upstream main and canary SHAs');
  return { main, canary };
}

function includes(tip, sha) {
  if (tip === sha) return true;
  try {
    git('merge-base', '--is-ancestor', sha, tip);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    // A newly arrived ref may not exist locally yet. That is not non-ancestry.
    throw error;
  }
}

function runsFor(workflow, sha, branch) {
  // Runs are newest first in this SHA+branch-filtered API. Do not filter out
  // pending or failed runs server-side. PR-only runs are ignored by latestCheck.
  const api = `repos/${REPO}/actions/workflows/${workflow}/runs?head_sha=${sha}&branch=${branch}&per_page=100`;
  const json = execFileSync('gh', ['api', api], { encoding: 'utf8' });
  return JSON.parse(json).workflow_runs;
}

function readCi(sha) {
  return CANARY_CHECKS.map((workflow) => ({
    workflow,
    ...latestCheck(runsFor(workflow, sha, 'canary'), sha, ['push', 'workflow_dispatch']),
  }));
}

export function localCheck(receipt, expected) {
  if (!receipt) return { state: 'missing' };
  if (receipt.schema !== LOCAL_SCHEMA || receipt.sha !== expected.sha || receipt.environment !== expected.environment) {
    return { state: 'mismatch' };
  }
  const commands = receipt.steps;
  if (!Array.isArray(commands) || commands.length !== LOCAL_STEPS.length ||
      !commands.every((step, index) => step === LOCAL_STEPS[index][1][0]) ||
      !Number.isFinite(Date.parse(receipt.completedAt))) return { state: 'invalid' };
  return { state: 'success', updatedAt: receipt.completedAt };
}

function runLocal(command, args, options) {
  // On Windows pnpm may exist only as pnpm.cmd. Pass only the fixed pnpm
  // verification commands (or --version) to cmd.exe; no candidate input is shell text.
  return process.platform === 'win32' && command === 'pnpm'
    ? execFileSync('cmd.exe', ['/d', '/c', command, ...args], options)
    : execFileSync(command, args, options);
}

function localContext(sha) {
  const root = realpathSync(git('rev-parse', '--show-toplevel'));
  if (root !== realpathSync(process.cwd()) || git('branch', '--show-current') !== 'canary' ||
      git('rev-parse', 'HEAD') !== sha || git('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('Expected the clean release operator canary checkout at the intended SHA');
  }
  const installedLock = join(root, 'node_modules', '.pnpm', 'lock.yaml');
  const environment = createHash('sha256').update(JSON.stringify({
    root, host: hostname(), os: process.platform, release: release(), arch: process.arch,
    node: [process.version, realpathSync(process.execPath)],
    pnpm: runLocal('pnpm', ['--version'], { encoding: 'utf8' }).trim(),
    installedLock: createHash('sha256').update(readFileSync(installedLock)).digest('hex'),
    settings: Object.entries(process.env).filter(([name]) =>
      /^(PATH$|CI$|NODE_|PNPM_|NPM_CONFIG_|npm_config_|UV_THREADPOOL_SIZE$)/.test(name)).sort(),
  })).digest('hex');
  return { sha, environment, path: git('rev-parse', '--path-format=absolute', '--git-path', 'fleet-release-candidate.json') };
}

function readLocal(sha) {
  const context = localContext(sha);
  const { path } = context;
  if (existsSync(`${path}.lock`)) return { state: 'busy' };
  try {
    const receipt = JSON.parse(readFileSync(path, 'utf8'));
    return existsSync(`${path}.lock`) ? { state: 'busy' } : localCheck(receipt, context);
  } catch (error) {
    if (error.code === 'ENOENT') return { state: 'missing' };
    if (error instanceof SyntaxError) return { state: 'invalid' };
    throw error;
  }
}

function prepareLocal(sha) {
  const context = localContext(sha);
  const { path } = context;
  const lock = `${path}.lock`;
  const fd = openSync(lock, 'wx', 0o600);
  let renamed = false;
  try {
    rmSync(path, { force: true });
    if (readRefs().canary !== sha) throw new Error('Canary moved before local verification');
    for (const [command, args] of LOCAL_STEPS) runLocal(command, args, { stdio: 'inherit' });
    if (localContext(sha).environment !== context.environment || readRefs().canary !== sha) {
      throw new Error('Checkout, environment or upstream canary changed during local verification');
    }
    const receipt = { schema: LOCAL_SCHEMA, sha, environment: context.environment, completedAt: new Date().toISOString(),
      steps: LOCAL_STEPS.map(([, args]) => args[0]) };
    writeFileSync(fd, `${JSON.stringify(receipt, null, 2)}\n`);
    renameSync(lock, path);
    renamed = true;
    return { state: 'local-passed', sha, completedAt: receipt.completedAt };
  } finally {
    closeSync(fd);
    if (!renamed) rmSync(lock, { force: true });
  }
}

async function main([mode, sha, intendedSha, ...rest]) {
  if (!SHA.test(sha) || rest.length) throw new Error('Expected a mode and full commit SHA');
  if (mode === 'ci' && !intendedSha) {
    const checks = readCi(sha);
    console.log(JSON.stringify({ sha, state: checks.every((check) => check.state === 'success')
      ? 'ci-passed-local-not-checked' : 'ci-not-verified', checks }, null, 2));
    return;
  }
  if (mode === 'prepare' && !intendedSha) {
    console.log(JSON.stringify(prepareLocal(sha), null, 2));
    return;
  }
  if (mode !== 'assess' || !SHA.test(intendedSha)) {
    throw new Error('usage: release-candidate.mjs ci|prepare <sha> OR assess <requested-sha> <intended-sha>');
  }
  const result = await assessCandidate({ requestedSha: sha, intendedSha, readRefs, includes, readChecks: (candidate) => [
    ...readCi(candidate), { workflow: 'operator-local', ...readLocal(candidate) },
  ] });
  if (result.state === 'already-in-main') {
    result.stableRelease = latestCheck(runsFor('stable-release.yml', result.sha, 'main'), result.sha, ['push'], 'main');
    // Even a successful run is not proof the publication checks passed.
    result.publication = 'not-confirmed';
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.state !== 'verified') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
