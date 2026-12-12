$ErrorActionPreference = 'Stop'
$recovery = Join-Path $env:LOCALAPPDATA 'LinkedInJobTracker\recovery'
$config = Join-Path $recovery 'config.json'
$launcher = Join-Path $recovery 'research-launcher.ps1'
if (-not (Test-Path -LiteralPath $config -PathType Leaf) -or -not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
  throw 'Run install-research-helper.cmd once from the full Job Tracker ZIP.'
}
$result = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $launcher | ConvertFrom-Json
if (-not $result.ok) { throw $result.error.message }
Write-Output 'Standalone Job Tracker research is ready.'
