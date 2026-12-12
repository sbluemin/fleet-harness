# Testing a Console update locally

A checkout reports channel `local` (`private: true`), so apply returns 403. A Desktop-managed install reports `managed_runtime_update_requires_relaunch`. The [fixture](../scripts/console-update-fixture.mjs) instead installs the build as a stable package in a disposable npm prefix and answers the release URLs locally. Changing the tag alone doesn't redirect GitHub.

Use a [fresh run](setup.md#isolate-the-console) **instead of** normal `serve`. The local manifest needs a higher stable version, matching tag, size and hash. The supervisor keeps npm on PATH while the old server exits.

```bash
F="$R/update-fixture"
node "$S/isolated-env.mjs" --run-dir "$R" --bin npm -- node "$S/console-update-fixture.mjs" prepare --worktree "$W" --dir "$F"
node "$S/isolated-env.mjs" --run-dir "$R" --bin npm -- node "$S/console-update-fixture.mjs" serve --dir "$F"
```

While that runs, use the UI (without a Theater the notice hides in the host avatar menu), or `node "$S/console-update-fixture.mjs" drive --dir "$F" --run-dir "$R"`. Apply 202 starts work; compare `drive.json`, `lifecycle.jsonl`, `console/update-progress.json`, installed version and replacement PID. `--delay-ms 1500` on prepare exposes progress. In a fresh case `--fail-install` makes postinstall exit 41: expect `install-failed`, the old version restored and a working server on the same port.

End with `node "$S/isolated-env.mjs" --run-dir "$R" -- node "$S/console-update-fixture.mjs" stop --dir "$F"`. Check `supervisor-stopped`, `lockRemains: false` and the listener closing, then [remove the run](setup.md#run-lifetime-and-reclamation). This isn't evidence about a published release or Desktop update.
