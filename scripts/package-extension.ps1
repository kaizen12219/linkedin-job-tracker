$ErrorActionPreference = 'Stop'
$trackerRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$trackerDist = Join-Path $trackerRoot 'dist'
$trackerVersion = (Get-Content -LiteralPath (Join-Path $trackerRoot 'manifest.json') -Raw | ConvertFrom-Json).version
& node (Join-Path $PSScriptRoot 'check-version.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Release metadata validation failed.' }
$trackerArchive = Join-Path $trackerDist ("linkedin-job-tracker-{0}-{1}.zip" -f $trackerVersion, (Get-Date -Format 'yyyyMMdd-HHmmss'))
# Deliberate allowlist: no legacy server scripts, keys, .env, source credentials, or tests.
$trackerFiles = @('manifest.json', 'popup.html', 'popup.css', 'folder.html', 'src/folder-access.js', 'src/folder-settings.js', 'src/background.js', 'src/kai-local-store-client.js', 'src/failure-reports.js', 'src/banned-companies.js', 'src/capture-policy.js', 'src/profile-routing.js', 'src/research-client.js', 'src/popup-kai-flow.js', 'src/scraper.js', 'src/detail-copy.js', 'src/jobright-scraper.js', 'src/jobright-content.js', 'src/job-collector.js', 'src/content.js', 'native/research-host.cjs', 'native/research-launcher.ps1', 'scripts/install-research-helper.ps1', 'scripts/install-research-helper.cmd', 'scripts/start-research.ps1', 'research-worker/server.js', 'research-worker/job-research.js', 'research-worker/package.json', 'research-worker/package-lock.json', 'research-worker/lib/atomic-file-store.mjs', 'research-worker/lib/browser-sign-in.mjs', 'research-worker/lib/capture-policy.cjs', 'research-worker/lib/errors.mjs', 'research-worker/lib/profile-routing.cjs', 'research-worker/lib/research-retry.mjs', 'research-worker/lib/tracker-desktop-dispatcher.mjs')
foreach ($trackerRelative in $trackerFiles) {
  $trackerSource = [System.IO.Path]::GetFullPath((Join-Path $trackerRoot $trackerRelative))
  if (-not $trackerSource.StartsWith($trackerRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $trackerSource -PathType Leaf)) { throw "Missing or unsafe extension asset: $trackerRelative" }
}
New-Item -ItemType Directory -Path $trackerDist -Force | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
$trackerZip = [System.IO.Compression.ZipFile]::Open($trackerArchive, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($trackerRelative in $trackerFiles) {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($trackerZip, (Join-Path $trackerRoot $trackerRelative), $trackerRelative, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally { $trackerZip.Dispose() }
Write-Output $trackerArchive
