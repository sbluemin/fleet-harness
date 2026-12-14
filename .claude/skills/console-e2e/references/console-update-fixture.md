# Testing a Console update locally

A checkout reports channel `local` (`private: true`), so apply returns 403. Desktop-managed installs delegate updates to their manager. To test the standalone worker, the [fixture](../scripts/console-update-fixture.mjs) installs the build as a stable package in a disposable npm prefix and answers the release URLs locally. Changing the tag alone doesn't redirect GitHub.

Use a [fresh run](setup.md#isolate-the-console) **instead of** normal `serve`. The local manifest needs a higher stable version, matching tag, size and hash. The supervisor keeps npm on PATH while the old server exits.

```bash
F="$R/update-fixture"
node "$S/isolated-env.mjs" --run-dir "$R" --bin npm -- node "$S/console-update-fixture.mjs" prepare --worktree "$W" --dir "$F"
node "$S/isolated-env.mjs" --run-dir "$R" --bin npm -- node "$S/console-update-fixture.mjs" serve --dir "$F"
```

While that runs, use the Console row in Help or `node "$S/console-update-fixture.mjs" drive --dir "$F" --run-dir "$R"`. Apply 202 means accepted, not installed. Match `serverId` and `operationId` from the response (`apply.body.operation` in `drive.json`) to `records[].operation` in `console/update-operation.json` and the worker’s `console/update-progress.json`. For `step: completed`, check that `observedGeneration` differs from `generation` and `observedVersion` matches `targetVersion`. Cross-check the installed version and replacement PID in `lifecycle.jsonl`. `--delay-ms 1500` on prepare exposes progress. In a fresh case `--fail-install` makes postinstall exit 41: expect `install-failed`, the old version restored and a working server on the same port.

End with `node "$S/isolated-env.mjs" --run-dir "$R" -- node "$S/console-update-fixture.mjs" stop --dir "$F"`. Check `supervisor-stopped`, `lockRemains: false` and the listener closing, then [remove the run](setup.md#run-lifetime-and-reclamation). This isn't evidence about a published release or Desktop update.

For a separate Desktop-managed WSL check, record the staged `console` and active `console/latest` directory inodes with the manager result and `operationId` when available. Count promotions by matching inodes, not events. In [#3319](https://github.com/sbluemin/fleet-harness/pull/3319), WSL1 inotify reported two `MOVED_TO` events for one `latest` replacement. A2 saw no inode, then the staged inode; legacy migration A7 saw the same inode twice. Only the count was rechecked; the update didn't run twice. In A1 the old tree moved out once, with one stop and one npm install. The new version, server PID and manager result confirmed one replacement.
