$ErrorActionPreference = 'Stop'
$sync = Join-Path (Split-Path -Parent $PSScriptRoot) 'Sync-Workflows.ps1'
$root = Join-Path ([IO.Path]::GetTempPath()) ('agent-workflows-sync-' + [guid]::NewGuid())
$upstream = Join-Path $root 'upstream'
$target = Join-Path $root 'reader'
$installRoot = Join-Path $root 'skills-home'

function Invoke-FixtureGit {
    & git @args
    if ($LASTEXITCODE -ne 0) { throw "Git fixture command failed: $($args -join ' ')" }
}

try {
    New-Item -Path $root -ItemType Directory | Out-Null
    Invoke-FixtureGit init --initial-branch=main $upstream
    $skillDir = Join-Path $upstream 'skills/development-workflow'
    New-Item -Path $skillDir -ItemType Directory -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $skillDir 'SKILL.md') -Value 'version 1'
    Copy-Item -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) 'Install-Skills.ps1') -Destination $upstream
    Invoke-FixtureGit -C $upstream add .
    Invoke-FixtureGit -C $upstream -c user.name=Fixture -c user.email=fixture@example.invalid commit -m initial
    Invoke-FixtureGit clone $upstream $target
    try {
        & $sync -Repository (Join-Path $target 'skills') -Branch main -ExpectedOrigin $upstream
        throw 'Expected nested directory to fail.'
    } catch {
        if ($_ -notmatch 'Repository must be the checkout root') { throw }
    }
    $result = & (Join-Path $target 'Install-Skills.ps1') -InstallRoot $installRoot -Link
    if (@($result | Where-Object Status -eq 'Installed').Count -ne 2) { throw 'Linked install failed.' }
    $result = & (Join-Path $target 'Install-Skills.ps1') -InstallRoot $installRoot -Link
    if (@($result | Where-Object Status -eq 'Unchanged').Count -ne 2) { throw 'Linked reinstall failed.' }
    Set-Content -LiteralPath (Join-Path $skillDir 'SKILL.md') -Value 'version 2'
    Invoke-FixtureGit -C $upstream -c user.name=Fixture -c user.email=fixture@example.invalid commit -am second
    & $sync -Repository $target -Branch main -ExpectedOrigin $upstream
    foreach ($agentPath in '.agents/skills', '.claude/skills') {
        $linked = Join-Path $installRoot "$agentPath/development-workflow/SKILL.md"
        if ((Get-Content -LiteralPath $linked) -ne 'version 2') { throw "Link did not see update: $agentPath" }
    }
    $original = Invoke-FixtureGit -C $target rev-parse HEAD
    & $sync -Repository $target -Branch main -ExpectedOrigin $upstream

    $local = Join-Path $target 'local.txt'
    Set-Content -LiteralPath $local -Value 'keep'
    try {
        & $sync -Repository $target -Branch main -ExpectedOrigin $upstream
        throw 'Expected dirty checkout to fail.'
    } catch {
        if ($_ -notmatch 'Checkout has local changes') { throw }
    }
    if ((Get-Content -LiteralPath $local) -ne 'keep') { throw 'Dirty checkout was changed.' }
    Invoke-FixtureGit -C $target add local.txt
    Invoke-FixtureGit -C $target -c user.name=Fixture -c user.email=fixture@example.invalid commit -m local
    $ahead = Invoke-FixtureGit -C $target rev-parse HEAD
    try {
        & $sync -Repository $target -Branch main -ExpectedOrigin $upstream
        throw 'Expected local commit to block sync.'
    } catch {
        if ($_ -notmatch 'merge-base failed') { throw }
    }
    if ((Invoke-FixtureGit -C $target rev-parse HEAD) -ne $ahead -or $ahead -eq $original) {
        throw 'Local commit was changed.'
    }
    'PASS: both linked targets, fast-forward, rerun, dirty checkout, local commits preserved.'
} finally {
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    if ($root.StartsWith($temp, [StringComparison]::OrdinalIgnoreCase) -and
        (Split-Path -Leaf $root) -like 'agent-workflows-sync-*' -and (Test-Path -LiteralPath $root)) {
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
