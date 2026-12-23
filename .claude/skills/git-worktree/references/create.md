# Start a topic

For a comparison without edits, use a [detached baseline](baseline.md). For edits use a fresh branch (`git check-ref-format --branch <topic>`) and an unused absolute path. Check local and remote names so the first push won't update someone else's topic. Examples below use placeholders.

```sh
git -C <root> fetch origin canary
git -C <root> worktree add -b <topic> <path> origin/canary
cd <path> && pnpm install --frozen-lockfile
```

Wait for install to finish successfully before building or testing. The workspace build in `postinstall` can still be running when `node_modules` appears. A second build once raced it and forced a reinstall.

`worktree add` creates the checkout even if installation later fails. Fix the install there; linking files from the main checkout mixes builds. Anchor every edit, background job and check to that absolute path. Check main status for stray edits if a command ran elsewhere.

The initial upstream can be `origin/canary`. Name the destination on first push: `git push -u origin HEAD:<topic>`.

## Before the first edit

Fleet-launched Claude sessions don't automatically load child `AGENTS.md` files. [#3639](https://github.com/sbluemin/fleet-harness/pull/3639#discussion_r4991672385) and [#3768](https://github.com/sbluemin/fleet-harness/pull/3768#discussion_r5018340143) both violated the neutral hover rule in `runtime/fleet-screen/AGENTS.md` and needed fixes after review.

From the worktree root, pass repo-relative files (even new ones) or directories ending in `/`. This walks only their ancestors and handles Git's NUL-separated paths, including spaces. Read the root instructions first, then the matching children.

```sh
printf '%s\0' runtime/fleet-screen/features/the-world/ |
while IFS= read -r -d '' file; do
  file=${file#./}
  while [[ $file == */* ]]; do
    file=${file%/*}
    if [[ -f "$file/AGENTS.md" ]]; then printf '%s\n' "$file/AGENTS.md"; fi
  done
  echo AGENTS.md
done | sort -u
```
