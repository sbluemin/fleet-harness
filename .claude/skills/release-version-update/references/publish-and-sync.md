# Publish a verified revision

## Predict app jobs before promotion

Read `stable-release.yml` and the reusable app workflows **at the candidate SHA**. Compare the highest three-part remote tags separately for `v*`, `desktop-v*` and `mobile-v*` (`git ls-remote --tags --refs --sort=-version:refname origin`). `git describe` only sees reachable tags. Verify local markers match before using their history.

For each shell inspect non-release commits, not just the final diff: `git log --format=%B --invert-grep --grep='^chore(release):' <marker>..<candidate> -- <shell> runtime/fleet-screen runtime/fleet-protocol runtime/fleet-openui`. Include shared changes even if the shell directory looks untouched.

- **Desktop:** compare `runtime/fleet-desktop/package.json` version with `desktop-v*`. Missing marker or mismatch builds the file version. Matching version plus relevant commits bumps and builds; otherwise carry from the previous **`v*` release**, not the desktop tag.
- **Mobile:** compare `runtime/fleet-mobile/app.json` → `expo.version` with `mobile-v*`. Android and iOS use separate `FLEET_MOBILE_DISTRIBUTION` and `FLEET_MOBILE_IOS_DISTRIBUTION` flags (`true`). If neither is enabled, skip; if unknown, state the conditional prediction. With distribution enabled, a mismatched marker builds the file version, a match bumps only for relevant commits, and a missing marker bumps even without matching commits (previous `v*` or full history determines minor vs patch). A bump advances Android and iOS build numbers. The two counters are `android.versionCode` and `ios.buildNumber`. There is no Mobile carry.

## Promote

From the clean operator canary checkout, fetch both branches and record main before prediction. Immediately before pushing, repeat `node scripts/release-candidate.mjs assess "$requested" "$candidate"`. Compare the returned main with that recorded SHA and confirm HEAD and upstream canary still equal the verified candidate. If refs changed, [reconcile and reassess](prepare.md); for `already-in-main` inspect publication instead.

For a release with `verified` and unchanged main, fast-forward with `git push --porcelain origin "$candidate:refs/heads/main"`. A moving ref could substitute untested commits between check and push. A rejection calls for fresh comparison, not force; “up to date” isn't a new publication. Ignored paths and bot pushes can skip the workflow.

## Verify publication

Find the Stable Release run matching the push or already-in-main SHA (`gh run list --branch main --workflow 'Stable Release' --commit <sha>`). Check a named run's `headSha` too. `resolve` reads main again: compare `release` → `Pin to the verified revision` with the prediction. A different revision can explain different app jobs.

Use `gh run watch <id> --exit-status` and inspect that attempt's jobs and steps, even after failure. `gh run view <id> --json attempt,headSha,conclusion,url` identifies the attempt; use `gh api --paginate repos/sbluemin/fleet-harness/actions/runs/<id>/attempts/<attempt>/jobs` for step conclusions. Link failed jobs; retry failed jobs for recovery rather than fabricating tags or another main commit. A duplicate request only needs observation.

- Look for run success plus successful `resolve`, `release`, `console-assets` and `publish-release`. Verify may reuse same-SHA Workspace Verify. A skipped release can leave a green run with no assets.
- Exactly one Desktop path succeeds: Windows x64 and macOS arm64 build, package and upload, **or** `desktop-carry` copies installers and available update metadata. Check warnings for missing metadata. `desktop-tag` marks a build, not an installation. A skipped build alone doesn't show carry.
- Check Android APK build and Firebase distribution separately, likewise iOS IPA and TestFlight. `publish-release` doesn't wait for Mobile; `mobile-tag` isn't device delivery. Distinguish skipped, failed and unknown.
- Fetch main and tags. Match `chore(release): vX.Y.Z` and its tag. Check `gh release view vX.Y.Z --json isDraft,publishedAt,tagName,url,assets` for a published release with `fleet-console-X.Y.Z.tgz`, `fleet-console.tgz`, `fleet-console-release.json` and `fleet-console-SHA256SUMS.txt`. Check `version` in the latest release's `fleet-console-release.json` at `https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console-release.json` too. A tag alone doesn't update clients.

## Bring the release back to canary

Stable Release moves main, not canary. After publication [synchronize canary](prepare.md#synchronize-canary) again. Concurrent PRs can make equality the wrong target: verify the release commit is an ancestor of `origin/canary` and report any newer work.
