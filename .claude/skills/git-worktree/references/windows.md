# Windows paths and pnpm junctions

On Windows 11 ARM64 NTFS (Git 2.56.1.windows.1, pnpm 10.33.2), a 248-character path worked with either long-path setting. At 311, `false` blocked add; `true` worked throughout. Adding with `true` and removing with `false` lost the registration and Git directory but **left the physical tree**. These are observations, not thresholds.

Choose a short physical root with no reparse-point ancestors. Budget for `.fleet/worktrees`, `.pnpm` and build output. `git -c core.longpaths=true …` applies to one invocation, so use it consistently for clone/add, status and removal. It doesn't fix path limits in other tools.

Compare `rev-parse --show-toplevel`, `--absolute-git-dir`, `--path-format=absolute --git-common-dir` and `worktree list --porcelain`. A detached HEAD can also be a standalone clone. For a linked comparison start with [baseline creation](baseline.md#create).

## Detached linked baseline

Use [baseline history and cleanup](baseline.md). Before status, enumerate one directory at a time, checking `ReparsePoint` before descending. A recursive scan across junctions can walk a sibling package. With links or an incomplete inventory, treat status as unknown rather than inferring cleanliness from tracked files alone.

After ordinary removal check the registration, recorded worktree Git directory and physical path separately, even on error. Use long-path-aware probes that distinguish missing from unreadable. Report residue instead of forcing a second removal.

## Standalone clone with pnpm links

The clone is its own main checkout, not a `worktree remove` target. Check for additional worktrees, unpublished refs and reflog-only work. For a quiet clone with regular files and trusted Git configuration, run the [clone inspector](../scripts/inspect-windows-checkout.ps1) from outside it in fresh PowerShell without `GIT_*` overrides. Use absolute paths and a separate process timeout for stalled filesystem calls.

```powershell
& $verifiedInspector -Checkout $clone -GitExe $gitExe -TimeoutSeconds 30
```

`--untracked-files=no` alone hides new files. The inspector rejects `assume-unchanged` and `skip-worktree`, and combines tracked status with a non-following inventory and ignore matching. A pnpm junction appears as one opaque entry; its target and sibling store are separate. Inspect ignored contents as well as untracked files for personal data. A timeout, unsupported layout (including nested Git metadata) or partial output isn't a clean result. This tool inventories, not deletes.

In a standalone fixture the inspector returned within 15 seconds, showing a tracked edit, an untracked file, ignored items including `.git/info/exclude` matches and the pnpm junction, not its sibling target. Nested Git metadata and a supervised timeout yielded no complete inventory. This tested inspection, not deletion.
