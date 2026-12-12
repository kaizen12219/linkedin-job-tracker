param([string]$BuilderRoot = '', [string]$NodePath = '', [string]$InstallRoot = '', [switch]$SkipRegistration)
$ErrorActionPreference = 'Stop'
function Get-RuntimeHash([string]$File) {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($File)
  try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}
$trackerRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $BuilderRoot) {
  $BuilderRoot = Join-Path $trackerRoot 'research-worker'
}
$workerSource = [IO.Path]::GetFullPath($BuilderRoot)
$workerFiles = @('server.js', 'job-research.js', 'package.json', 'package-lock.json', 'lib\atomic-file-store.mjs', 'lib\browser-sign-in.mjs', 'lib\capture-policy.cjs', 'lib\errors.mjs', 'lib\profile-routing.cjs', 'lib\research-retry.mjs', 'lib\tracker-desktop-dispatcher.mjs')
foreach ($relative in $workerFiles) {
  if (-not (Test-Path -LiteralPath (Join-Path $workerSource $relative) -PathType Leaf)) { throw 'The standalone tracker research files are missing. Extract the full extension ZIP and run this installer again.' }
}
$workerPackage = Get-Content -LiteralPath (Join-Path $workerSource 'package.json') -Raw | ConvertFrom-Json
if ($workerPackage.name -ne 'linkedin-job-tracker-research') { throw 'Choose a LinkedIn Job Tracker research package.' }
if (-not $NodePath) {
  $pathNode = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $NodePath = if ($pathNode) { $pathNode.Source } else { throw 'Install Node.js 22.12 or newer, then run research recovery setup again.' }
}
$nodeSource = [IO.Path]::GetFullPath($NodePath)
if (-not (Test-Path -LiteralPath $nodeSource -PathType Leaf)) { throw 'A Node.js runtime is required for research recovery.' }
try {
  $nodeVersion = & $nodeSource -p 'process.versions.node'
  if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]'22.12.0') { throw 'Unsupported Node.js version.' }
} catch { throw 'Research recovery needs a working Node.js 22.12 or newer runtime.' }
$hostName = 'com.applicantally.job_research'
$hostRoot = if ($InstallRoot) { [IO.Path]::GetFullPath($InstallRoot) } else { Join-Path $env:LOCALAPPDATA 'LinkedInJobTracker\recovery' }
if ($SkipRegistration -and -not $InstallRoot) { throw 'Choose an isolated InstallRoot when skipping browser registration.' }
New-Item -ItemType Directory -Path $hostRoot -Force | Out-Null
$packageHash = Get-RuntimeHash (Join-Path $workerSource 'package-lock.json')
$releaseHashes = $workerFiles | ForEach-Object { Get-RuntimeHash (Join-Path $workerSource $_) }
$workerDigest = [Security.Cryptography.SHA256]::Create()
try { $workerRevision = ([BitConverter]::ToString($workerDigest.ComputeHash([Text.Encoding]::UTF8.GetBytes(($releaseHashes -join ':'))))).Replace('-', '').ToLowerInvariant() }
finally { $workerDigest.Dispose() }
$workerRoot = Join-Path $hostRoot (Join-Path 'workers' $workerRevision)
$dependenciesStamp = Join-Path $workerRoot '.dependencies-installed'
if (-not (Test-Path -LiteralPath $dependenciesStamp -PathType Leaf)) {
  $npmCli = Join-Path (Split-Path -Parent $nodeSource) 'node_modules\npm\bin\npm-cli.js'
  if (-not (Test-Path -LiteralPath $npmCli -PathType Leaf)) { throw 'Install the standard Node.js distribution with npm, then rerun research recovery setup.' }
  New-Item -ItemType Directory -Path (Join-Path $workerRoot 'lib') -Force | Out-Null
  foreach ($relative in $workerFiles) { Copy-Item -LiteralPath (Join-Path $workerSource $relative) -Destination (Join-Path $workerRoot $relative) -Force }
  Push-Location -LiteralPath $workerRoot
  try {
    & $nodeSource $npmCli ci --omit=dev --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'The standalone research dependencies could not be installed.' }
  } finally { Pop-Location }
  [IO.File]::WriteAllText($dependenciesStamp, $packageHash)
}
# Own the runtime instead of depending on an app/cache path that an update can
# remove. Content-addressed folders keep an active worker's executable intact
# when a later installation selects a different Node.js version.
$nodeHash = Get-RuntimeHash $nodeSource
$runtimeRoot = Join-Path $hostRoot (Join-Path 'runtime' $nodeHash)
New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
$nodeExecutable = Join-Path $runtimeRoot 'node.exe'
if (-not (Test-Path -LiteralPath $nodeExecutable -PathType Leaf) -or
    (Get-RuntimeHash $nodeExecutable) -ne $nodeHash) {
  $runtimeStage = Join-Path $runtimeRoot ('node-' + [Guid]::NewGuid().ToString('N') + '.tmp')
  try {
    Copy-Item -LiteralPath $nodeSource -Destination $runtimeStage -Force
    if ((Get-RuntimeHash $runtimeStage) -ne $nodeHash) { throw 'The research runtime copy could not be verified.' }
    Move-Item -LiteralPath $runtimeStage -Destination $nodeExecutable -Force
  } finally { if (Test-Path -LiteralPath $runtimeStage) { Remove-Item -LiteralPath $runtimeStage -Force } }
}
Copy-Item -LiteralPath (Join-Path $trackerRoot 'native\research-host.cjs') -Destination (Join-Path $hostRoot 'research-host.cjs') -Force
Copy-Item -LiteralPath (Join-Path $trackerRoot 'native\research-launcher.ps1') -Destination (Join-Path $hostRoot 'research-launcher.ps1') -Force
$utf8 = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText((Join-Path $hostRoot 'config.json'), (@{ version=1; nodeExecutable=$nodeExecutable; workerRoot=$workerRoot; stateDir=$hostRoot } | ConvertTo-Json), $utf8)
$launcher = Join-Path $hostRoot 'research-host.cmd'
$quotedNode = $nodeExecutable.Replace('%', '%%')
[IO.File]::WriteAllText($launcher, "@echo off`r`nchcp 65001 >nul`r`n`"$quotedNode`" `"%~dp0research-host.cjs`" `"%~1`"`r`n", $utf8)
$manifestPath = Join-Path $hostRoot 'com.applicantally.job_research.json'
[IO.File]::WriteAllText($manifestPath, (@{ name=$hostName; description='Start or check LinkedIn job research'; path=$launcher; type='stdio'; allowed_origins=@('chrome-extension://lomiekljcjnlhfpklnjmmhomknfigofn/') } | ConvertTo-Json), $utf8)
# Per-user registration; only this extension can invoke the fixed start/status helper.
if (-not $SkipRegistration) {
  foreach ($browserKey in @('Software\Google\Chrome', 'Software\Microsoft\Edge', 'Software\Chromium')) {
    $registryKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("$browserKey\NativeMessagingHosts\$hostName")
    try { $registryKey.SetValue('', $manifestPath, [Microsoft.Win32.RegistryValueKind]::String) } finally { $registryKey.Dispose() }
  }
}
Write-Output 'Research recovery is installed. Reload the extension, then click Start / reconnect research in its popup.'
