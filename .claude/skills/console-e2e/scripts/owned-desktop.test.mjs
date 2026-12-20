import assert from 'node:assert/strict';
import test from 'node:test';
import { selectOwnedDesktop } from './stop-owned-desktop.mjs';

test('only the running Desktop and helpers in the target tree block launch and enter stop selection', { skip: process.platform === 'win32' }, () => {
  const tree = '/work/target tree';
  const desktop = `${tree}/runtime/fleet-desktop`;
  const bundle = `${desktop}/.stage/dev-app/Fleet Console Dev.app/Contents`;
  const main = `${bundle}/MacOS/Electron`;
  const helper = `${bundle}/Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper`;
  const launch = `node ${tree}/.claude/skills/console-e2e/scripts/launch-owned-desktop.mjs ${tree} -- env -i ${main} ${desktop}`;
  const unrelated = [
    `10 1 /bin/sh -c ${launch}`,
    `11 10 ${launch}`,
    `12 1 /other/Fleet.app/Contents/MacOS/Electron --log-file=${desktop}/log`,
    `13 1 ${desktop}-other/Fleet.app/Contents/MacOS/Electron`,
  ];
  assert.deepEqual(selectOwnedDesktop(unrelated.join('\n'), tree).all, []);
  const table = [...unrelated, `20 1 ${main} ${desktop}`, `21 20 ${helper} --type=renderer`];
  const { mains, helpers, all } = selectOwnedDesktop(table.join('\n'), tree);
  assert.deepEqual(mains.map(row => row.pid), [20]);
  assert.deepEqual(helpers.map(row => row.pid), [21]);
  assert.deepEqual(all.map(row => row.pid), [20, 21]);
});
