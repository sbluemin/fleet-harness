# Stable Release execution and ref synchronization

### Phase 5 — Fast-forward main (this is the release)

Enter this phase only for an authorized release, not candidate preparation or synchronization-only requests. Run from `<canary-path>` using the successfully verified Phase 4 SHA `VERIFIED_CANARY_HEAD` and the original `REQUESTED_CANARY_HEAD`.

1. `git fetch origin canary main`. Record the fetched main SHA for this attempt.
2. Confirm canary is clean, matches `origin/canary`, and has exactly `VERIFIED_CANARY_HEAD`. If canary advanced, return to Phase 2 to synchronize and verify the new tip; never include unverified commits.
3. Record the expected app paths for `VERIFIED_CANARY_HEAD` using the preflight below **before** pushing. Unknown is a valid expectation; this comparison does not change the release gates.
4. Immediately before the existing fast-forward, run `node scripts/release-candidate.mjs assess "$REQUESTED_CANARY_HEAD" "$VERIFIED_CANARY_HEAD"`. The gate rechecks ancestry, the live refs and both evidence sets. Proceed only on `verified` and if its `main` matches the SHA recorded before preflight. For `already-in-main`, skip the push and inspect Phase 6 read-only. For any other result, stop; return to the relevant earlier phase to resolve it.
5. In the existing release path only, push the **literal verified SHA**, not a ref that may advance: `git push --porcelain origin "$VERIFIED_CANARY_HEAD:refs/heads/main"`. If the result is `up to date`, treat it as another path having already advanced main; do not claim a new push or publication.

This push must be a fast-forward. The live check and push are not atomic across two refs; pinning the SHA ensures a concurrent canary change never substitutes unverified code. If GitHub rejects the push, stop. Never `--force`, never `--force-with-lease` to `main`, never merge on `main`, never push a topic SHA.

**Cutover and recovery:** Keep the existing human-requested release entry point and Stable Release as the sole publisher. After review/approval, use candidate preparation and its guard in that entry point; do not enable a second scheduler or a publisher. If the CI collector is unavailable, query the four underlying runs through `assess`; the summary is not a gate. If local reuse is unavailable, rerun the full local preparation in Phase 4 for the current SHA. If live refs, checks or receipt cannot be verified, stop rather than bypassing the guard. Roll back the preparation change via the normal reviewed canary PR path if needed; do not repeat or roll back a live release as a test.

Stable Release starts only when the pusher is not `github-actions[bot]` and the changed paths are not all ignored. The first job commit message is the canary tip subject, not `chore(release):`.

#### App preflight — before the main fast-forward

Use `.github/workflows/stable-release.yml` at the verified candidate SHA as the source of truth. Read `Resolve next version`, `Resolve desktop shell version`, `Resolve mobile shell version`, and the app job conditions there; follow each `uses:` into its same-revision workflow for platform gates. The table below describes the current rules, not a substitute for the pinned YAML.

- **Terminal:** Inspect the YAML and version files at the candidate, not the working tree. List remote tags, select the highest matching three-part version **separately** for `v*`, `desktop-v*`, and `mobile-v*` as the workflow does, and use the fetched marker refs for the commit queries. Do not substitute `git describe` or restrict the tag selection to ancestors. If a selected tag is missing locally or points to a different object than the remote ref, refresh the tags or record the affected path as unknown.

  ```bash
  sha="$VERIFIED_CANARY_HEAD"
  git show "${sha}:.github/workflows/stable-release.yml"
  git show "${sha}:runtime/fleet-desktop/package.json" | jq -r '.version'
  git show "${sha}:runtime/fleet-mobile/app.json" | jq -r '.expo | [.version, .android.versionCode, .ios.buildNumber] | @tsv'
  git ls-remote --tags --refs --sort=-version:refname origin 'refs/tags/v*' 'refs/tags/desktop-v*' 'refs/tags/mobile-v*'
  ```

  When the workflow calls for a history check, set `desktop_range` and `mobile_range` to the applicable `<tag>..<candidate SHA>` ranges from the table (or just the candidate SHA when Mobile has no release tag either). Run only the applicable query. The workflow checks commits, not just the final file diff; `feat` in the matching commit bodies selects minor, otherwise patch.

  ```bash
  git log --format=%B --invert-grep --grep='^chore(release):' "$desktop_range" -- \
    runtime/fleet-desktop runtime/fleet-screen runtime/fleet-protocol runtime/fleet-openui
  git log --format=%B --invert-grep --grep='^chore(release):' "$mobile_range" -- \
    runtime/fleet-mobile runtime/fleet-screen runtime/fleet-protocol runtime/fleet-openui
  ```

- **Shared GitHub screen:** Switch **Code** to the exact candidate SHA and open the workflow and version files there. Use **Tags** for the three version series and **Compare** (`<tag>...<candidate SHA>`) to inspect commits and their changed paths when the tag is an ancestor. Skip release commits; the aggregate **Files changed** tab is not enough. Use the terminal range above if Compare cannot show the exact history, for example when the tag is not an ancestor.

| App | Expected path for a run that reaches `should_release == 'true'` |
|---|---|
| Desktop (Windows x64, macOS arm64) | Compare `runtime/fleet-desktop/package.json` to `desktop-v*`. No marker or a version mismatch → build at the file version without another bump. Otherwise, a non-release commit in the Desktop shell or shared screen paths above since the marker → bump and build; no such commit → `desktop-carry` from the previous **`v*` release**, not from the desktop marker. Stable Release has no Desktop distribution variable and does not pass the reusable workflow's recovery-only `macos_only` input. |
| Mobile (Android, iOS) | Compare `runtime/fleet-mobile/app.json` (`expo.version`, not `package.json`) to `mobile-v*`. If at least one platform is enabled: a marker/version mismatch → build at the file version; matching version with a non-release commit in the Mobile shell or shared screen paths → bump and build; matching version with no such commit → no new distribution. With no marker, **bump and build** even if there are no matching commits: use the previous `v*` tag only to choose minor vs patch. A Mobile bump also advances Android `versionCode` and iOS `buildNumber`. |

For Mobile, record Android (`FLEET_MOBILE_DISTRIBUTION` → Firebase App Distribution) and iOS (`FLEET_MOBILE_IOS_DISTRIBUTION` → TestFlight) separately. Only the exact value `true` enables a platform. With both disabled, version resolution and Mobile distribution are skipped. If a relevant flag state is not already known from authorized context, record **unknown**, with the conditional expectation (e.g. “new build and distribution if enabled”). Do not look up repository variables or secrets to fill it in. Mobile has no carry job or GitHub Release asset carry path.

Record the candidate SHA, tag/version evidence, relevant paths, and expectation or reason for uncertainty for each platform. If the trigger is ignored, the release-commit guard stops the run, or there are no commits beyond the latest `v*` tag, do not expect app jobs. Recheck the evidence if the candidate changes. In the run, `headSha` identifies the push, but `resolve` reads `main` again; compare the prediction with the revision pinned by `release` (`Pin to the verified revision`), not just the displayed push SHA. If it differs, keep the original prediction and note the changed revision instead of treating a mismatch as a build failure. Check the run's **Workflow file** for the executed rules if they differ from the candidate YAML.

### Phase 6 — Watch Stable Release to completion

1. Resolve the run whose `headSha` is the SHA just pushed to `main`, or the already-in-main SHA reported by the gate. In the latter case, do not push, redispatch or retry as part of the duplicate request. Report missing/unconfirmed, in progress, or failed separately; report published only from the evidence below.

   ```
   gh run list --repo sbluemin/fleet-harness --branch main --workflow "Stable Release" \
     --json databaseId,headSha,status,conclusion,url,displayTitle --limit 10
   ```

2. Watch that run until it reaches a terminal conclusion (`gh run watch <id> --exit-status`, or poll). Typical wall-clock is several minutes (verify + release assets). Do not declare success from a still-running `release` job.

3. Compare the preflight with this attempt's observed app jobs and steps (see below). Do this for a failed run too; do not infer an app outcome from the overall run conclusion.

4. Success means all of:

   - Run `conclusion: success`.
   - `resolve`, `release`, `console-assets`, and `publish-release` succeeded. `verify / verify` either succeeded or was skipped because `resolve` found a passing canary Workspace Verify run on the same SHA.
   - Exactly one of `desktop-build` or `desktop-carry` succeeded (the other is skipped).
   - `git fetch origin main --tags` shows `origin/main` as `chore(release): vX.Y.Z`.
   - `gh release view vX.Y.Z --json isDraft,publishedAt,tagName,url,assets` is not a draft and lists `fleet-console-X.Y.Z.tgz`, `fleet-console.tgz`, `fleet-console-release.json`, and `fleet-console-SHA256SUMS.txt`.
   - `curl -fsSL https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console-release.json` reports `"version": "X.Y.Z"` — installs and self-updates follow this manifest, not the tag.

5. On failure: stop. Report the run URL and the failed job. Do not locally craft a `chore(release):` commit, tag, or asset upload to "finish" it. Re-running the failed GitHub jobs is allowed; pushing a new empty commit to `main` is not, unless the user explicitly directs a recovery.

#### Observed app build and distribution paths

- **Terminal:** Set `run_id` and `attempt` to the observed run ID and attempt (`gh run view "$run_id" --repo sbluemin/fleet-harness --json attempt,headSha,conclusion,url`). Read that attempt's jobs and steps without mutating the run:

  ```bash
  gh api --paginate "repos/sbluemin/fleet-harness/actions/runs/${run_id}/attempts/${attempt}/jobs?per_page=100" \
    --jq '.jobs[] | {name, conclusion, html_url, steps: [.steps[] | {number, name, conclusion}]}'
  ```

- **Shared GitHub screen:** Open **Actions → Stable Release → run matching the pushed SHA**. Select the same attempt, open each app job, and expand the relevant steps. Record job links and step conclusions, not just the green or red badge on the run summary. If log details require sign-in, use the job and step metadata above or leave unavailable details unknown.

| App | Positive evidence | When evidence is missing or differs |
|---|---|---|
| Desktop | For each `desktop-build` child (Windows x64, macOS arm64), check `Build desktop shell`, the packaging step, and `Upload shell installer(s) to the GitHub Release`. For carry, check `desktop-carry` → `Carry forward desktop assets from the previous release` (installers and available update metadata). `desktop-tag` is the marker job for build only; `publish-release` confirms the draft was published, not that a Desktop client installed it. | A skipped build is not carry unless the carry step succeeded. If carry warns that updater metadata is missing, record that separately. A failed or partially completed build is not a successful build-and-upload for both platforms. |
| Android | `mobile-build / Build and distribute Android` → `Build and verify the release APK`, then `Distribute to Firebase App Distribution`. | Report build and distribution independently. A skipped job does not establish whether its gate was off or the parent path was skipped unless there is separate evidence. |
| iOS | `mobile-build / Build and distribute iOS (TestFlight)` → `Build and verify the release IPA`, then `Distribute to TestFlight`. | Report build and distribution independently. A skipped job does not establish whether its gate was off or the parent path was skipped unless there is separate evidence. |

Compare each observed row to its preflight expectation. Keep `skipped`, `failed`, and `unknown` distinct: missing or uninspected evidence is unknown, and a Mobile skip never proves carry. `mobile-tag` is a shared version marker, not per-platform delivery evidence; `publish-release` does not wait for Mobile. A successful distribution step confirms the CI-side delivery action only, not App Store availability, tester receipt, or installation on a device.

### Phase 7 — Fast-forward canary to the release commit

Stable Release does **not** move `canary`. After Phase 6 success:

```
git fetch origin main canary --tags
```

Then:

- If `origin/canary` is still an ancestor of `origin/main` (no concurrent canary landings): `git -C <canary-path> merge --ff-only origin/main`, then `git -C <canary-path> push origin HEAD:canary`.
- If `origin/canary` advanced while CI ran (`git rev-list --left-right --count origin/main...origin/canary` shows both sides ahead): first `git -C <canary-path> merge --ff-only origin/canary` so the checkout matches the advanced tip, then `git -C <canary-path> merge --no-edit origin/main` with the same changelog/version conflict rule as Phase 2, then `git -C <canary-path> push origin HEAD:canary`. Do not force-push. Stop if that merge is still diverged after the push.

If local `main` exists and is not checked out in another worktree, fast-forward that ref too (`git fetch origin main:main`). Confirm `origin/main` is the `vX.Y.Z` release commit and that `origin/canary` contains it. When no concurrent work landed, `canary` = `origin/canary` = `origin/main` = `vX.Y.Z`. When concurrent work landed, report that canary contains the release commit and is ahead of `origin/main`.

### Phase 8 — Report in Korean

- Canary checkout path and that HEAD was `canary`.
- synchronization: old canary SHA → SHA after fetch/FF/merge, and whether `origin/main` had to be merged in.
- Commits shipped (`origin/main` before the push → canary tip pushed).
- Pending fragments consumed vs commits with no fragment.
- Local `pnpm build` / `typecheck` / `test` / fragment `--check` pass or fail; any canary fix commit SHAs.
- Whether `release-tip-guard` reported release-affecting or ignorable.
- Main push SHA and the Stable Release run URL.
- Published version, tag, GitHub Release URL, Console assets and latest manifest version.
- App comparison: candidate and pinned revision, expected or unknown paths, and actual Windows/macOS build and upload vs carry, Android build/Firebase, and iOS build/TestFlight. Link the evidence for each and explain any mismatch or unknown.
- Final refs: equality of `canary` / `origin/canary` / `origin/main` / the version tag, or that canary contains the release commit and is ahead, or that synchronization found nothing to ship.
