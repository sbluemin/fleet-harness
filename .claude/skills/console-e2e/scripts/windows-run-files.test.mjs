import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readOwnedRunReceipt } from './e2e-resources.mjs';

// Public registry only: freshly registered fixtures, explicit receipts, no Desktop.
test('Windows registry: independent runs, refusal and reviewed disposal', { skip: process.platform !== 'win32' }, t => {
  const previous = process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID;
  process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = 'registry-only-synthetic-session';
  t.after(() => { if (previous === undefined) delete process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID; else process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = previous; });
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'registry-only-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo'), receipts = path.join(base, 'receipts'), fleet = path.join(repo, '.fleet');
  fs.mkdirSync(receipts); execFileSync('git', ['init', '-q', repo]); fs.mkdirSync(fleet);
  const evidence = path.join(receipts, 'proof'); fs.writeFileSync(evidence, 'self-owned synthetic fixture, no runtime started');
  const subject = { id: 'subject', root: path.join(fleet, 'e2e-subject'), receipt: path.join(receipts, 'subject.json') };
  const control = { id: 'control', root: path.join(fleet, 'e2e-control'), receipt: path.join(receipts, 'control.json') };
  const localOnly = { id: 'local', root: path.join(fleet, 'e2e-local'), receipt: path.join(receipts, 'local.json') };
  const appData = (r) => path.join(r.root, 'home', 'AppData');
  const cli = (r, command, ...rest) => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./e2e-resources.mjs', import.meta.url)), command,
      '--objective', r.id, '--receipt', r.receipt, ...rest], { encoding: 'utf8' });
    assert.equal(result.error, undefined); assert.notEqual(result.status, null, result.stderr);
    return { exit: result.status, doc: JSON.parse(result.stdout) };
  };
  const apply = (r, ...rest) => cli(r, 'reclaim', '--apply', '--evidence', evidence, ...rest);
  const item = result => result.doc.results[0].resources[0];
  const assertData = (file, data) => assert.equal(fs.readFileSync(file, 'utf8'), data);
  const readBytes = p => fs.readFileSync(p);
  for (const [r, mode] of [[subject, 'both'], [control, null], [localOnly, 'local']]) {
    const init = cli(r, 'init', '--run-dir', r.root, ...(mode ? ['--windows-home-appdata', mode] : []));
    assert.equal(init.exit, 0, JSON.stringify(init.doc)); assert.equal(init.doc.runDir, r.root);
  }
  const slots = r => [r.receipt, path.join(r.root, 'owner'), path.join(r.root, '.e2e-run.json')];
  const snapshot = r => slots(r).map(p => [fs.lstatSync(p, { bigint: true }).ino, readBytes(p)]);
  const originalControl = snapshot(control);
  const runDir = subject.root, receipt = subject.receipt, objective = subject.id;
  const owned = readOwnedRunReceipt(receipt, { objective, runDir }); assert.match(owned.sid, /^S-1-/);
  assert.equal(owned.platform, 'win32'); assert.throws(() => readOwnedRunReceipt(receipt, { objective, runDir, creator: 'another-session' }));
  const originalReceipt = readBytes(receipt);
  fs.writeFileSync(receipt, JSON.stringify({ ...owned, sid: 'S-1-0-0' }));
  try { assert.equal(apply(subject).doc.results[0].error.code, 'receipt_invalid'); }
  finally { fs.writeFileSync(receipt, originalReceipt); }
  assert.notEqual(apply({ ...subject, id: control.id }).exit, 0);
  const copy = path.join(receipts, 'copied'); fs.copyFileSync(receipt, copy);
  assert.throws(() => readOwnedRunReceipt(copy, { objective, runDir }), { code: 'receipt_invalid' });
  const owner = path.join(runDir, 'owner'); fs.renameSync(owner, `${owner}.original`); fs.copyFileSync(`${owner}.original`, owner);
  assert.equal(item(apply(subject)).reason, 'owner_mismatch'); fs.unlinkSync(owner); fs.renameSync(`${owner}.original`, owner);
  fs.renameSync(runDir, `${runDir}.original`); fs.mkdirSync(runDir);
  assert.equal(item(apply(subject)).reason, 'path_replaced'); assert.deepEqual(fs.readdirSync(runDir), []);
  fs.rmdirSync(runDir); fs.renameSync(`${runDir}.original`, runDir);
  const external = path.join(base, 'unrelated'), desktop = path.join(runDir, 'desktop'), file = path.join(desktop, 'entry');
  fs.mkdirSync(external); const sentinel = path.join(external, 'safe'); fs.writeFileSync(sentinel, 'untouched');
  fs.symlinkSync(external, desktop, 'junction'); assert.notEqual(apply(subject).exit, 0); fs.rmdirSync(desktop);
  fs.mkdirSync(desktop); fs.linkSync(sentinel, file); assert.notEqual(apply(subject).exit, 0); fs.unlinkSync(file);
  fs.writeFileSync(file, 'private');
  const aclTool = path.join(process.env.SystemRoot, 'System32', 'icacls.exe');
  fs.writeFileSync(`${file}:other`, 'unreviewed'); assert.notEqual(apply(subject).exit, 0);
  assertData(`${file}:other`, 'unreviewed'); fs.unlinkSync(`${file}:other`);
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const orphan = path.join(runDir, `.e2e-active.${dead}`); fs.writeFileSync(orphan, 'unsettled');
  assert.equal(item(apply(subject)).reason, 'wrapper_exit_unverified'); assertData(orphan, 'unsettled'); fs.unlinkSync(orphan);
  const active = path.join(runDir, `.e2e-active.${process.pid}`); fs.writeFileSync(active, 'active');
  const claim = path.join(runDir, '.e2e-reclaiming'); fs.writeFileSync(claim, 'claim');
  assert.equal(item(apply(subject)).reason, 'reclaim_in_progress'); assertData(active, 'active'); fs.unlinkSync(claim);
  assert.equal(item(apply(subject)).reason, 'wrapper_active'); fs.unlinkSync(active);
  const inventory = (r = subject) => item(cli(r, 'list')).inventory;
  const accepted = d => ['--accept-state', d, '--accept-ref', 'fixture owner reviewed exact synthetic state'];
  const local = path.join(appData(subject), 'Local'), roaming = path.join(appData(subject), 'Roaming');
  const cache = path.join(local, 'cache'), settings = path.join(roaming, 'settings');
  fs.writeFileSync(cache, 'synthetic local'); fs.writeFileSync(settings, 'synthetic roaming');
  execFileSync(aclTool, [local, '/grant', '*S-1-1-0:(R)']);
  try {
    assert.equal(apply(subject).doc.results[0].error.code, 'acl_not_private');
    assertData(cache, 'synthetic local');
  } finally { execFileSync(aclTool, [local, '/remove:g', '*S-1-1-0']); }
  const localCache = path.join(appData(localOnly), 'Local', 'cache'); fs.writeFileSync(localCache, 'local only');
  const localList = inventory(localOnly);
  assert.deepEqual(localList.state.map(entry => entry.name), ['home/AppData/Local']);
  assert.equal(item(apply(localOnly)).reason, 'unattributed_state'); assertData(localCache, 'local only');
  const unregisteredRoaming = path.join(appData(localOnly), 'Roaming'); fs.mkdirSync(unregisteredRoaming);
  assert.equal(item(apply(localOnly, ...accepted(inventory(localOnly).stateDigest))).reason, 'unrecognized_content');
  assert.ok(fs.existsSync(unregisteredRoaming)); assertData(localCache, 'local only'); fs.rmdirSync(unregisteredRoaming);
  assert.equal(apply(localOnly, ...accepted(inventory(localOnly).stateDigest)).exit, 0);

  // Same spelling and private ownership do not register an AppData tree made after init.
  const profileEntry = path.join(appData(control), 'Local', 'profile-data');
  fs.mkdirSync(path.dirname(profileEntry), { recursive: true }); fs.writeFileSync(profileEntry, 'keep profile');
  assert.deepEqual(inventory(control).state, []);
  assert.equal(item(apply(control)).reason, 'unrecognized_content'); assertData(profileEntry, 'keep profile');
  fs.unlinkSync(profileEntry); fs.rmdirSync(path.dirname(profileEntry)); fs.rmdirSync(appData(control));

  const before = snapshot(subject), listed = cli(subject, 'list'), freshList = item(listed).inventory, digest = freshList.stateDigest;
  assert.match(digest, /^[a-f0-9]{64}$/); assert.equal(freshList.listingComplete, true);
  assert.deepEqual(freshList.state.map(entry => entry.name), ['desktop', 'home/AppData/Local', 'home/AppData/Roaming']);
  assert.ok(freshList.state[1].listing.some(entry => entry.path === path.relative(runDir, cache)));
  assert.ok(freshList.state[2].listing.some(entry => entry.path === path.relative(runDir, settings)));
  const plan = cli(subject, 'reclaim'); assert.equal(plan.doc.mode, 'plan'); assert.ok(item(plan).plan.stateNeedsDisposition);
  assert.deepEqual(snapshot(subject), before); assertData(file, 'private'); assert.equal(inventory().stateDigest, digest);
  assert.equal(item(apply(subject)).reason, 'unattributed_state');
  assert.equal(apply(subject, '--accept-state', digest).doc.error.code, 'usage');
  assert.equal(cli(subject, 'reclaim', '--apply', ...accepted(digest)).doc.error.code, 'evidence_required');
  assertData(cache, 'synthetic local'); assertData(settings, 'synthetic roaming');
  fs.writeFileSync(cache, 'review again');
  assert.equal(item(apply(subject, ...accepted(digest))).reason, 'state_changed'); assertData(cache, 'review again');
  const unknown = path.join(appData(subject), 'LocalLow'); fs.mkdirSync(unknown);
  const unknownFile = path.join(unknown, 'keep'); fs.writeFileSync(unknownFile, 'keep');
  assert.deepEqual(inventory().unrecognized, [path.relative(runDir, unknown)]);
  assert.equal(item(apply(subject, ...accepted(inventory().stateDigest))).reason, 'unrecognized_content');
  assertData(unknownFile, 'keep'); assertData(cache, 'review again'); fs.unlinkSync(unknownFile); fs.rmdirSync(unknown);

  // A re-created directory at the exact registered name cannot be adopted.
  const savedLocal = path.join(base, 'saved-local'); fs.renameSync(local, savedLocal); fs.mkdirSync(local);
  fs.writeFileSync(cache, 'keep replacement');
  assert.deepEqual(inventory().unrecognized, [path.relative(runDir, local)]);
  assert.equal(item(apply(subject, ...accepted(inventory().stateDigest))).reason, 'unrecognized_content');
  assertData(cache, 'keep replacement'); fs.unlinkSync(cache); fs.rmdirSync(local);
  fs.symlinkSync(external, local, 'junction');
  assert.equal(apply(subject, ...accepted(digest)).doc.results[0].error.code, 'link_or_special_file');
  assertData(sentinel, 'untouched'); fs.rmdirSync(local); fs.renameSync(savedLocal, local);

  const many = path.join(local, 'large'); fs.mkdirSync(many);
  for (let i = 0; i < 2000; i++) fs.writeFileSync(path.join(many, `${i}`), 'test');
  const truncated = inventory(); assert.equal(truncated.listingComplete, false);
  assert.equal(item(apply(subject, ...accepted(truncated.stateDigest))).reason, 'listing_truncated');
  assert.equal(fs.readdirSync(many).length, 2000); assertData(settings, 'synthetic roaming');
  fs.rmSync(many, { recursive: true }); // Remove the disposable inputs we just created, not via registry disposal.

  const reviewed = inventory(); assert.equal(reviewed.listingComplete, true);
  const fresh = reviewed.stateDigest; assert.notEqual(fresh, digest); const closed = apply(subject, ...accepted(fresh));
  assert.equal(closed.exit, 0); assert.equal(fs.existsSync(runDir), false); assert.equal(JSON.stringify(closed.doc).includes(owned.nonce), false);
  const check = cli(subject, 'check'); assert.equal(check.exit, 0); assert.equal(check.doc.complete, true);
  assert.deepEqual(snapshot(control), originalControl); assertData(sentinel, 'untouched');
  assert.equal(apply(control).exit, 0); assert.equal(cli(control, 'check').exit, 0);
  const closedRecord = JSON.parse(fs.readFileSync(receipt, 'utf8')).closed;
  assert.equal(closedRecord.acceptRef, accepted(fresh)[3]);
  assert.equal(closedRecord.evidence.bytes, fs.statSync(evidence).size);
  assert.match(closedRecord.evidence.sha256, /^[a-f0-9]{64}$/);
  t.diagnostic(`Local only and Local/Roaming listed and kept by default; unregistered, unknown, replaced and junction entries refused; reviewed apply=${closed.exit} check=${check.exit}; no receipt details exported`);
});
