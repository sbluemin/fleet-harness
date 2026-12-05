# A read-only inventory for a quiescent, independently owned Windows clone.
# No output is a removal authorization; any error invalidates the whole inventory.
param(
    [Parameter(Mandatory=$true)][string]$Checkout,
    [Parameter(Mandatory=$true)][string]$GitExe,
    [ValidateRange(1,600)][int]$TimeoutSeconds = 30
)

$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
$utf8 = [Text.UTF8Encoding]::new($false,$true)
$nul = [char]0
$reparse = [IO.FileAttributes]::ReparsePoint

function Remaining {
    $left = $TimeoutSeconds * 1000 - $clock.ElapsedMilliseconds
    if ($left -le 0) { throw 'Checkout inspection timed out' }
    return [int]$left
}

function Invoke-Git([string]$Arguments, [int[]]$Expected = @(0), [string]$InputRecords = '') {
    $si = [Diagnostics.ProcessStartInfo]::new($GitExe, "--no-optional-locks -c core.fsmonitor=false $Arguments")
    $si.WorkingDirectory = $root
    $si.UseShellExecute = $false
    $si.RedirectStandardInput = $true
    $si.RedirectStandardOutput = $true
    $si.RedirectStandardError = $true
    $si.StandardOutputEncoding = $utf8
    $si.StandardErrorEncoding = $utf8
    $si.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
    $p = [Diagnostics.Process]::Start($si)
    try {
        $stdout = $p.StandardOutput.ReadToEndAsync()
        $stderr = $p.StandardError.ReadToEndAsync()
        if ($InputRecords.Length) {
            $bytes = $utf8.GetBytes($InputRecords)
            $write = $p.StandardInput.BaseStream.WriteAsync($bytes,0,$bytes.Length)
            if (-not $write.Wait((Remaining))) { throw "Git timed out: $Arguments" }
        }
        # Close only the raw stream; the text writer must not add a BOM to NUL-delimited input.
        $p.StandardInput.BaseStream.Close()
        if (-not $p.WaitForExit((Remaining)) -or -not $stdout.Wait((Remaining)) -or -not $stderr.Wait((Remaining))) {
            throw "Git timed out: $Arguments"
        }
        if ($p.ExitCode -notin $Expected -or $stderr.Result.Length) {
            throw "Git inspection failed ($($p.ExitCode)): $Arguments`n$($stderr.Result)"
        }
        return $stdout.Result
    } finally {
        try { if (-not $p.HasExited) { $p.Kill() } } finally { $p.Dispose() }
    }
}

function Split-Nul([string]$Data) {
    if (-not $Data.Length) { return }
    if (-not $Data.EndsWith($nul)) { throw 'Incomplete Git output (missing NUL)' }
    $Data.Substring(0,$Data.Length-1).Split($nul)
}

function Plain-Ancestors([string]$Path) {
    $parts = [Collections.Generic.Stack[string]]::new()
    for ($at=$Path; $at; $at=[IO.Path]::GetDirectoryName($at)) { $parts.Push($at) }
    foreach ($at in $parts) {
        $null = Remaining
        $item = Get-Item -LiteralPath $at -Force
        if (-not $item.PSIsContainer -or ($item.Attributes -band $reparse)) { throw "Non-physical directory: $at" }
    }
}

if ($Checkout -notmatch '^[A-Za-z]:[\\/]' -or $GitExe -notmatch '^[A-Za-z]:[\\/]') {
    throw 'Checkout and Git executable must be absolute local drive paths'
}
# A Git environment override could select a different index, config or ignore rules.
# Decline instead of silently dropping the user's effective ignore configuration.
if (Get-ChildItem Env: | Where-Object Name -Like 'GIT_*') {
    throw 'Run from a fresh shell without Git environment overrides'
}
$root = [IO.Path]::GetFullPath($Checkout).TrimEnd('\','/')
if ($root -match '^[A-Za-z]:$') { throw 'A drive root is not a checkout' }
Plain-Ancestors $root
Plain-Ancestors (Join-Path $root '.git')
if ((Get-Item -LiteralPath $GitExe -Force).PSIsContainer) { throw 'Pass the Git executable, not a directory' }

$pending = [Collections.Generic.Stack[string]]::new()
$pending.Push($root)
$entries = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
$links = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
while ($pending.Count) {
    $null = Remaining
    $parent = $pending.Pop()
    foreach ($item in (Get-ChildItem -LiteralPath $parent -Force)) {
        $null = Remaining
        $name = $item.FullName.Substring($root.Length+1).Replace('\','/')
        if ($name -ieq '.git') { continue }
        $isLink = [bool]($item.Attributes -band $reparse)
        if ($item.Name -ieq '.git' -or ($isLink -and $item.Name -ieq '.gitignore')) {
            throw "Nested Git metadata or linked ignore rules: $name"
        }
        $kind = if ($isLink) {'reparse'} elseif ($item.PSIsContainer) {'directory'} else {'file'}
        $entries.Add($name,$kind)
        if ($isLink) { $null = $links.Add($name) }
        elseif ($kind -eq 'directory') { $pending.Push($item.FullName) }
    }
}

$absoluteGitDir = Join-Path $root '.git'
foreach ($query in @('--absolute-git-dir','--path-format=absolute --git-common-dir','--show-toplevel')) {
    $actual = (Invoke-Git "rev-parse $query").TrimEnd("`r","`n").Replace('/','\')
    $expected = if ($query -eq '--show-toplevel') {$root} else {$absoluteGitDir}
    if ($actual -ine $expected) { throw "Not a standalone clone at $root ($query)" }
}
$tracked = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
# Only H is an ordinary cached entry. Lowercase marks assume-unchanged; S marks skip-worktree.
foreach ($line in (Split-Nul (Invoke-Git 'ls-files -v --stage -z'))) {
    if ($line -cnotmatch '^H (100644|100755) [0-9a-f]+ 0\t(.+)$') { throw "Unsupported index entry: $line" }
    $name = $Matches[2]
    if (-not $tracked.Add($name)) { throw "Duplicate index entry: $name" }
    for ($at=$name; $at; $at=$at -replace '(^[^/]+$|/[^/]+$)','') {
        if ($links.Contains($at)) { throw "Tracked path intersects a reparse point: $name" }
    }
}
$trackedStatus = @(Split-Nul (Invoke-Git 'status --porcelain=v1 -z --no-renames --untracked-files=no'))

# Feed only the enumerated entries, without trailing slashes; never feed a descendant of a reparse point.
$unknown = @($entries.Keys | Where-Object { -not $tracked.Contains($_) })
$inventory = @(
    if ($unknown.Length) {
        $records = ($unknown -join $nul) + $nul
        $fields = @(Split-Nul (Invoke-Git 'check-ignore --stdin -z -v --non-matching --no-index' @(0,1) $records))
        if ($fields.Length -ne $unknown.Length*4) { throw 'Incomplete ignore classification' }
        for ($i=0; $i -lt $unknown.Length; $i++) {
            $offset=$i*4
            $name=$fields[$offset+3]; $pattern=$fields[$offset+2]
            if ($name -cne $unknown[$i]) { throw 'Ignore result differs from request' }
            [pscustomobject]@{path=$name; kind=$entries[$name]; ignored=([bool]$pattern -and -not $pattern.StartsWith('!')); pattern=$pattern}
        }
    }
)
$null = Remaining
[pscustomobject]@{complete=$true; checkout=$root; milliseconds=$clock.ElapsedMilliseconds; trackedStatus=$trackedStatus; inventory=$inventory} | ConvertTo-Json -Depth 5
