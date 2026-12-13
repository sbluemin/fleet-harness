# Windows ARM64 automation

Start web checks in [Fleet Browser](fleet-browser.md). For the [agent-browser fallback](agent-browser.md), an absent `win32-arm64` client didn't mean Electron or Chrome couldn't run. Windows ARM64 can emulate the official x64 client. Match the version of the cached `agent-browser` npm package; set `$packageRoot` to that package and `$toolDir` to an empty scratch directory:

```powershell
$version = (Get-Content -Raw (Join-Path $packageRoot "package.json") | ConvertFrom-Json).version
gh release download "v$version" -R vercel-labs/agent-browser -p "agent-browser-win32-x64.exe" -D $toolDir
$env:AGENT_BROWSER_SKILLS_DIR = Join-Path $packageRoot "skill-data"
$ab = Join-Path $toolDir "agent-browser-win32-x64.exe"
& $ab skills get core --full
```

Use `& $ab` for subsequent CLI calls. Report the client and target architectures separately. CDP input tests DOM handling, not scan codes, native accelerators, Windows IME or ConPTY. For Electron use the [Desktop notes](desktop/setup.md); use a private guest profile rather than the person's Windows installation.
