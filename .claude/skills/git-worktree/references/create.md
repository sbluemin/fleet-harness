# Start a topic

For a comparison without edits, use a [detached baseline](baseline.md). For edits use a fresh branch (`git check-ref-format --branch <topic>`) and an unused absolute path. Check local and remote names so the first push won't update someone else's topic. Examples below use placeholders.

```sh
git -C <root> fetch origin canary
git -C <root> worktree add -b <topic> <path> origin/canary
cd <path> && pnpm install --frozen-lockfile
```

A second build raced the workspace build in `postinstall` and forced a reinstall. Even if `node_modules` is present, let the install command finish successfully before starting a build or test in that tree.

`worktree add` creates the checkout even if installation later fails. Fix the install there; linking files from the main checkout mixes builds. Anchor every edit, background job and check to that absolute path. Check main status for stray edits if a command ran elsewhere.

The initial upstream can be `origin/canary`. Name the destination on first push: `git push -u origin HEAD:<topic>`.
