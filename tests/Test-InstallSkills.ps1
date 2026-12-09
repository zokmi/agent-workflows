$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$installer = Join-Path $repo 'Install-Skills.ps1'
$source = Join-Path $repo 'skills/development-workflow'
$root = Join-Path ([IO.Path]::GetTempPath()) ('agent-workflows-' + [guid]::NewGuid())
function Assert($condition, $message) { if (!$condition) { throw $message } }

try {
    $preview = & $installer -InstallRoot $root -Preview
    Assert (@($preview | Where-Object Status -eq 'WouldInstall').Count -eq 2) 'Wrong preview.'
    Assert (!(Test-Path -LiteralPath $root)) 'Preview wrote to disk.'
    $installed = & $installer -InstallRoot $root
    Assert (@($installed | Where-Object Status -eq 'Installed').Count -eq 2) 'Both targets required.'
    $rerun = & $installer -InstallRoot $root
    Assert (@($rerun | Where-Object Status -eq 'Unchanged').Count -eq 2) 'Rerun must be unchanged.'
    $codex = Join-Path $root '.agents/skills/development-workflow'
    $claude = Join-Path $root '.claude/skills/development-workflow'
    foreach ($folder in $codex, $claude) {
        foreach ($file in Get-ChildItem -LiteralPath $source -File -Recurse) {
            $relative = $file.FullName.Substring($source.Length + 1)
            $dest = Join-Path $folder $relative
            Assert ((Get-FileHash -LiteralPath $dest).Hash -eq (Get-FileHash -LiteralPath $file.FullName).Hash) "Missing or different file: $relative"
        }
    }
    $changed = Join-Path $codex 'references/testing.md'
    Add-Content -LiteralPath $changed -Value 'Local edit'
    $before = (Get-FileHash -LiteralPath $changed).Hash
    $result = & $installer -Agent Codex -InstallRoot $root
    Assert ($result.Status -eq 'Conflict') 'Changed reference must conflict.'
    Assert ((Get-FileHash -LiteralPath $changed).Hash -eq $before) 'Conflict overwrote the file.'
    $claudeOnly = Join-Path $root 'claude-only'
    $one = & $installer -Agent ClaudeCode -InstallRoot $claudeOnly
    Assert ($one.Status -eq 'Installed') 'Single target failed.'
    Assert (!(Test-Path -LiteralPath (Join-Path $claudeOnly '.agents'))) 'Wrong agent target.'
    'PASS: preview, both targets, matching content, rerun, conflict, selected agent.'
} finally {
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    if ($root.StartsWith($temp, [StringComparison]::OrdinalIgnoreCase) -and
        (Split-Path -Leaf $root) -like 'agent-workflows-*' -and (Test-Path -LiteralPath $root)) {
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
