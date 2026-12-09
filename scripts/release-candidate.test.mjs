import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessCandidate, latestCheck, localCheck } from './release-candidate.mjs';

const [main, old, next, newer] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(40));
const history = [main, old, next, newer];
const green = [{ workflow: 'preflight', state: 'success' }];

function assess({ requestedSha = old, intendedSha = old, refs = [{ main, canary: old }], readChecks = async () => green } = {}) {
  let calls = 0;
  return assessCandidate({ requestedSha, intendedSha, readChecks,
    includes: async (tip, sha) => history.indexOf(tip) >= history.indexOf(sha),
    readRefs: async () => refs[Math.min(calls++, refs.length - 1)],
  });
}

test('only the newest exact-SHA canary evidence counts; newer failures cannot be hidden', () => {
  const run = { head_sha: old, head_branch: 'canary', event: 'push', status: 'completed', run_attempt: 1, run_number: 1, conclusion: 'success' };
  const failed = { ...run, run_number: 2, conclusion: 'failure' };
  const wrongSha = { ...run, head_sha: next, run_number: 3 };
  const pr = { ...run, event: 'pull_request', run_number: 4 };
  assert.equal(latestCheck([wrongSha, pr, run, failed], old, ['push']).state, 'failure');
  assert.equal(latestCheck([wrongSha, pr], old, ['push']).state, 'missing');
});

test('a local receipt needs all four commands on this exact SHA and operator environment', () => {
  const expected = { sha: old, environment: 'operator-A' };
  const receipt = { schema: 1, ...expected, completedAt: '2026-12-09T10:00:00Z',
    steps: ['build', 'typecheck', 'test', 'scripts/compile-changelog-fragments.mjs'] };
  assert.equal(localCheck(receipt, expected).state, 'success');
  assert.equal(localCheck(null, expected).state, 'missing');
  assert.equal(localCheck(receipt, { ...expected, environment: 'operator-B' }).state, 'mismatch');
  assert.equal(localCheck(receipt, { ...expected, sha: next }).state, 'mismatch');
  assert.equal(localCheck({ ...receipt, steps: receipt.steps.slice(0, 3) }, expected).state, 'invalid');
});

test('ready evidence passes; a changed candidate must obtain its own evidence before passing', async () => {
  assert.equal((await assess()).state, 'verified');
  const refs = [{ main, canary: next }];
  assert.equal((await assess({ refs })).state, 'canary-changed');
  const seen = [];
  const result = await assess({ intendedSha: next, refs, readChecks: async (sha) => { seen.push(sha); return green; } });
  assert.deepEqual(seen, [next]);
  assert.equal(result.sha, next);
});

test('no promotion with unsuccessful evidence or when canary moves during evidence validation', async () => {
  for (const state of ['missing', 'pending', 'failure']) {
    const result = await assess({ readChecks: async () => [{ state }] });
    assert.equal(result.state, 'not-verified', state);
  }
  const refs = [{ main, canary: old }, { main, canary: next }];
  assert.equal((await assess({ refs })).state, 'refs-changed');
});

test('a request already incorporated by the other release path is not reused to send a new tip', async () => {
  const readChecks = async () => assert.fail('must not verify again after main already includes the request');
  const result = await assess({ intendedSha: next, refs: [{ main: old, canary: next }], readChecks });
  assert.deepEqual(result, { state: 'already-in-main', sha: old });
  const refs = [{ main, canary: old }, { main: next, canary: newer }];
  assert.deepEqual(await assess({ refs }), result);
});
