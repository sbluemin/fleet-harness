---
name: rebase-on-canary
description: Rebase an existing Fleet topic onto remote canary and check conflict resolutions. Use git-worktree for a new topic and release-version-update for releases.
---

# Rebase on Canary

Plain rebase flattened a topic's merge commits and reopened conflicts the merge had already solved. First test whether the fetched base is already an ancestor of the topic. If so, leave HEAD unchanged and report zero rewrites.

Use the active topic or specified worktree, remote `origin`, base `canary`. Keep shared branches (`main`, `master`, `canary`) and the base out of the rewrite. `sync_local_base=no` skips updating the local mirror; it doesn't change the rebase target. `conflict_mode=stop` leaves the first conflict for inspection; otherwise integrate both changes.

Follow the [remote-base procedure](references/rebase.md) for preview, conflict handling and checks. Report old and new tips, conflict decisions, validation and ahead/behind counts. A local rebase changes commit IDs; PR publication handles the remote lease.
