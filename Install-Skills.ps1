#Requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('All', 'Codex', 'ClaudeCode')]
    [string]$Agent = 'All',
    [ValidateNotNullOrEmpty()]
    [string]$InstallRoot = $HOME,
    [switch]$Preview,
    [switch]$Link
)

$ErrorActionPreference = 'Stop'

function Get-SkillFiles([string]$Directory) {
    $files = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Recurse -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Unsupported reparse point in skill: $($item.FullName)"
        }
        if (!$item.PSIsContainer) {
            $relative = $item.FullName.Substring($Directory.Length + 1)
            $files[$relative] = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash
        }
    }
    return $files
}

# Add another agent by mapping its skills directory relative to the installation root.
$targets = [ordered]@{ Codex = '.agents/skills'; ClaudeCode = '.claude/skills' }
$linkType = 'SymbolicLink'
if ([IO.Path]::DirectorySeparatorChar -eq '\') { $linkType = 'Junction' }
$root = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($InstallRoot)
$sourceRoot = Join-Path $PSScriptRoot 'skills'
$skills = @(Get-ChildItem -LiteralPath $sourceRoot -Directory | Where-Object {
    Test-Path -LiteralPath (Join-Path $_.FullName 'SKILL.md') -PathType Leaf
})
if (!$skills.Count) { throw "No skills found: $sourceRoot" }

foreach ($skill in $skills) {
    $source = $skill.FullName
    if ($skill.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked source: $source" }
    $expected = Get-SkillFiles $source
    foreach ($target in $targets.Keys) {
        if ($Agent -ne 'All' -and $Agent -ne $target) { continue }
        $parent = Join-Path $root $targets[$target]
        $destination = Join-Path $parent $skill.Name
        $existing = Get-Item -LiteralPath $destination -Force -ErrorAction SilentlyContinue
        $status = 'Conflict'
        if ($existing) {
            if ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                if ($Link -and $existing.LinkType -eq $linkType -and $existing.Target -ceq $source) {
                    $status = 'Unchanged'
                }
            } elseif (!$Link -and $existing.PSIsContainer) {
                try {
                    $actual = Get-SkillFiles $existing.FullName
                    $different = @($expected.Keys | Where-Object { $expected[$_] -ne $actual[$_] })
                    if ($actual.Count -eq $expected.Count -and !$different.Count) { $status = 'Unchanged' }
                } catch {
                    Write-Verbose $_
                }
            }
        } elseif ($Preview) {
            $status = 'WouldInstall'
        } else {
            [IO.Directory]::CreateDirectory($parent) | Out-Null
            if ($Link) {
                New-Item -Path $destination -ItemType $linkType -Target $source | Out-Null
            } else {
                $staging = Join-Path $parent ('.install-' + [guid]::NewGuid())
                [IO.Directory]::CreateDirectory($staging) | Out-Null
                try {
                    foreach ($relative in $expected.Keys) {
                        $copy = Join-Path $staging $relative
                        [IO.Directory]::CreateDirectory((Split-Path -Parent $copy)) | Out-Null
                        [IO.File]::Copy((Join-Path $source $relative), $copy)
                        if ((Get-FileHash -LiteralPath $copy).Hash -ne $expected[$relative]) {
                            throw "Source changed during install: $relative"
                        }
                    }
                    [IO.Directory]::Move($staging, $destination)
                } finally {
                    if ([IO.Directory]::Exists($staging) -and
                        (Split-Path -Parent ([IO.Path]::GetFullPath($staging))) -eq [IO.Path]::GetFullPath($parent)) {
                        [IO.Directory]::Delete($staging, $true)
                    }
                }
            }
            $status = 'Installed'
        }

        if ($status -eq 'Conflict') { Write-Warning "Conflict; kept existing path: $destination" }
        [pscustomobject]@{ Agent = $target; Skill = $skill.Name; Status = $status; Path = $destination }
    }
}
