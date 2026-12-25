# Publish a verified revision

## Predict app jobs before promotion

Read `stable-release.yml` and `desktop-release.yml` **at the candidate SHA**. Compare the highest three-part remote tags separately for `v*` and `desktop-v*` (`git ls-remote --tags --refs --sort=-version:refname origin`). `git describe` only sees reachable tags. Verify local markers match before using their history.

**Desktop:** compare the `runtime/fleet-desktop/package.json` version with `desktop-v*`. A missing marker or mismatch builds the file version. If they match, inspect non-release commits, not just the final diff: `git log --format=%B --invert-grep --grep='^chore(release):' <marker>..<candidate> -- runtime/fleet-desktop runtime/fleet-desktop-newer runtime/fleet-screen runtime/fleet-protocol runtime/fleet-openui`. Relevant commits (including shared changes) trigger a bump and build; otherwise carry from the previous **`v*` release**, not the desktop tag.

**Mobile:** `stable-release.yml` does not version, sign, distribute or tag mobile apps. There are no mobile jobs to predict.

## Promote

From the clean operator canary checkout, fetch both branches and record main before prediction. Immediately before pushing, repeat `node scripts/release-candidate.mjs assess "$requested" "$candidate"`. Compare the returned main with that recorded SHA and confirm HEAD and upstream canary still equal the verified candidate. If refs changed, [reconcile and reassess](prepare.md); for `already-in-main` inspect publication instead.

For a release with `verified` and unchanged main, fast-forward with `git push --porcelain origin "${candidate}:refs/heads/main"`. Keep the braces because zsh reads `:r` as a modifier on an unbraced variable. A moving ref could substitute untested commits between check and push. A rejection calls for fresh comparison, not force; “up to date” isn't a new publication. Ignored paths and bot pushes can skip the workflow.

## Verify publication

Find the Stable Release run matching the push or already-in-main SHA (`gh run list --branch main --workflow 'Stable Release' --commit <sha>`). Check a named run's `headSha` too. `resolve` reads main again: compare `release` → `Pin to the verified revision` with the prediction. A different revision can explain different app jobs. `resolve` also computes the versions, and `desktop-build` starts beside `release`. If `release` fails, the installer jobs still build, then fail at upload after waiting ten minutes for the draft; fix `release` first.

Watch `publish-release` rather than waiting for the whole run, and inspect that attempt's jobs and steps, even after failure. `gh run view <id> --json attempt,headSha,conclusion,url` identifies the attempt; use `gh api --paginate repos/sbluemin/fleet-harness/actions/runs/<id>/attempts/<attempt>/jobs` for step conclusions. Link failed jobs; retry failed jobs for recovery rather than fabricating tags or another main commit. To rebuild installers for an older tag with `Desktop Release`, dispatch it from a ref whose workflow matches that source: the workflow runs build and upload scripts from the checked-out `ref`. A duplicate request only needs observation.

- Look for successful `resolve`, `release`, `console-assets` and `publish-release`. Verify may reuse same-SHA Workspace Verify. A skipped release can leave a green run with no assets.
- Exactly one Desktop path succeeds: Windows x64 and macOS arm64 build, package and upload, **or** `desktop-carry` copies installers and available update metadata. Check warnings for missing metadata. `desktop-tag` marks a build, not an installation. A skipped build alone doesn't show carry.
- `fleet-desktop-build` (the Rust/Tauri app, `Fleet-Desktop-*`) runs only when the desktop is built and may finish after `publish-release`, which does not wait for it. The release is public once `publish-release` succeeds; report these assets separately. They are complete when `latest-fleet-desktop-mac.yml` and `latest-fleet-desktop.yml` are on the release. Rerun its failed jobs alone, or dispatch `Fleet Desktop Release` with the tag.
- Mobile tester distribution runs separately from Stable Release. For the manual procedure, see `runtime/fleet-mobile/DISTRIBUTION.md`.
- Fetch main and tags. Match `chore(release): vX.Y.Z` and its tag. Check `gh release view vX.Y.Z --json isDraft,publishedAt,tagName,url,assets` for a published release with `fleet-console-X.Y.Z.tgz`, `fleet-console.tgz`, `fleet-console-release.json` and `fleet-console-SHA256SUMS.txt`. Check `version` in the latest release's `fleet-console-release.json` at `https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console-release.json` too. A tag alone doesn't update clients.

## Bring the release back to canary

Stable Release moves main, not canary. After publication [synchronize canary](prepare.md#synchronize-canary) again. Concurrent PRs can make equality the wrong target: verify the release commit is an ancestor of `origin/canary` and report any newer work.
