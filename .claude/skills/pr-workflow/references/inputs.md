# Find the right PR

`gh repo view --json nameWithOwner` distinguishes the repository from a fork. Use `gh pr view [number] --json number,url,baseRefName,headRepositoryOwner,headRepository,headRefName,headRefOid,isDraft` (omit the number for the current branch). Compare the head repository, branch and SHA with local HEAD before pushing: a resumed session can be in a different worktree. The topic differs from `canary`.

Defaults: current topic, non-draft, `auto_merge=true`, `merge_method=squash` (`merge` and `rebase` are alternatives). A draft or `auto_merge=false` keeps the branch and checkout for follow-up rather than [merging](merge-and-cleanup.md). Apply any `scope_hint` to unresolved feedback.

On resume recover the request, exclusions and pre-fix head from the PR history. Reuse evidence for unchanged work. A new push doesn't reset the [automatic review window](review-wait.md#observe-the-single-automatic-pass).
