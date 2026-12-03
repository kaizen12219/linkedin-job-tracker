param([string]$BuilderRoot = 'D:\rezi-builder-mcp\rezi-builder-mcp', [string]$NodePath = '', [string]$InstallRoot = '', [switch]$SkipRegistration)
$ErrorActionPreference = 'Stop'
function Get-RuntimeHash([string]$File) {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($File)
  try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}
$trackerRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$workerRoot = [IO.Path]::GetFullPath($BuilderRoot)
foreach ($relative in @('server.js', 'job-research.js')) {
  if (-not (Test-Path -LiteralPath (Join-Path $workerRoot $relative) -PathType Leaf)) { throw 'Research files are missing from the selected worker folder.' }
}
if (-not $NodePath) {
  $bundledNode = Join-Path $env:USERPROFILE 'Documents\Workspace\WindowTop\dist\mcp\node.exe'
  $pathNode = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $NodePath = if ($pathNode) { $pathNode.Source } elseif (Test-Path -LiteralPath $bundledNode -PathType Leaf) { $bundledNode } else { throw 'Install Node.js 20 or newer, then run research recovery setup again.' }
}
$nodeSource = [IO.Path]::GetFullPath($NodePath)
if (-not (Test-Path -LiteralPath $nodeSource -PathType Leaf)) { throw 'A Node.js runtime is required for research recovery.' }
try {
  $nodeVersion = & $nodeSource -p 'parseInt(process.versions.node)'
  if ($LASTEXITCODE -ne 0 -or [int]$nodeVersion -lt 20) { throw 'Unsupported Node.js version.' }
} catch { throw 'Research recovery needs a working Node.js 20 or newer runtime.' }
$hostName = 'com.applicantally.job_research'
$hostRoot = if ($InstallRoot) { [IO.Path]::GetFullPath($InstallRoot) } else { Join-Path $env:LOCALAPPDATA 'ApplicantAlly\JobResearchRecovery' }
if ($SkipRegistration -and -not $InstallRoot) { throw 'Choose an isolated InstallRoot when skipping browser registration.' }
New-Item -ItemType Directory -Path $hostRoot -Force | Out-Null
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
