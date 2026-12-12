---
name: release-version-update
description: Prepare a fleet-harness canary release candidate without publishing, or run a user-requested canary synchronization and Stable Release or watch that run. Not for ordinary PR merges or editing local version numbers.
---

# Release Version Update

Moving `main` starts publication for release inputs. A prepared candidate, synchronized checkout and published release are three different results.

| Goal | Path |
|---|---|
| Prepare a candidate | [Prepare local evidence](references/prepare.md#candidate-evidence) for the current upstream SHA. No branch writes. |
| Synchronize only | [Reconcile canary](references/prepare.md#synchronize-canary) with main. Report the range without moving main. |
| Release | [Synchronize and verify](references/prepare.md), then [promote the pinned SHA and follow publication](references/publish-and-sync.md). |
| Resume a run | [Match the run and inspect its assets](references/publish-and-sync.md#verify-publication). A second push can start a different release. |

`.github/workflows/stable-release.yml` computes versions, updates workspaces and changelogs, creates the release commit and tags, and publishes assets. Local version edits or npm uploads don't update Console installations: they follow the latest GitHub Release manifest. Report what actually moved, the run and release links, app outcomes and final ref relationships.
