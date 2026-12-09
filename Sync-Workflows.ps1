#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$Repository = $PSScriptRoot,
    [Parameter(Mandatory)]
    [ValidateNotNullOrEmpty()]
    [string]$Branch,
    [string]$ExpectedOrigin = 'https://github.com/zokmi/agent-workflows.git'
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath $Repository).ProviderPath
function Invoke-RepositoryGit {
    $output = & git -C $repo @args
    if ($LASTEXITCODE -ne 0) { throw "git $($args[0]) failed (exit $LASTEXITCODE)." }
    $output
}

# Git computes the prefix after resolving platform-specific path aliases.
if (Invoke-RepositoryGit rev-parse --show-prefix) {
    throw 'Repository must be the checkout root.'
}
Invoke-RepositoryGit check-ref-format "refs/heads/$Branch"
if ((Invoke-RepositoryGit branch --show-current) -cne $Branch) {
    throw "Checkout must be on $Branch."
}
if ((Invoke-RepositoryGit remote get-url origin) -cne $ExpectedOrigin) {
    throw 'Origin does not match ExpectedOrigin.'
}
if (Invoke-RepositoryGit status --porcelain --untracked-files=all) {
    throw 'Checkout has local changes. Sync stopped.'
}

Invoke-RepositoryGit fetch --no-tags origin "refs/heads/$Branch"
$next = Invoke-RepositoryGit rev-parse --verify 'FETCH_HEAD^{commit}'
Invoke-RepositoryGit merge-base --is-ancestor HEAD $next
Invoke-RepositoryGit merge --ff-only $next
Invoke-RepositoryGit rev-parse HEAD
