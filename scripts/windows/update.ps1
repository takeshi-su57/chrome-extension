# LuckyPlans Chrome extension: download the latest release into the folder
# Chrome loads it from. Run by the "LuckyPlans extension update" scheduled
# task (see install.ps1); safe to run by hand at any time.
# The extension notices the new files within 5 minutes and reloads itself.
param(
  [string]$BaseUrl = 'https://takeshi-su57.github.io/chrome-extension/',
  [string]$Root = (Join-Path $env:LOCALAPPDATA 'LuckyPlans')
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$target = Join-Path $Root 'chrome-extension'
$log = Join-Path $Root 'update.log'
New-Item -ItemType Directory -Force -Path $Root, $target | Out-Null

function Write-Log([string]$Message) {
  $line = '{0:u} {1}' -f (Get-Date), $Message
  Add-Content -Path $log -Value $line
  Write-Host $Message
}

try {
  $latest = Invoke-RestMethod -Uri ($BaseUrl + 'latest.json') -Headers @{ 'Cache-Control' = 'no-cache' }
  $manifestPath = Join-Path $target 'manifest.json'
  $installed = if (Test-Path $manifestPath) { (Get-Content $manifestPath -Raw | ConvertFrom-Json).version } else { $null }
  if ($installed -eq $latest.version) {
    Write-Log "Up to date ($installed)."
    exit 0
  }

  $work = Join-Path ([IO.Path]::GetTempPath()) ('luckyplans-' + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    $zip = Join-Path $work 'extension.zip'
    Invoke-WebRequest -Uri ($BaseUrl + $latest.zip) -OutFile $zip
    $hash = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLowerInvariant()
    if ($hash -ne $latest.sha256) { throw "Checksum mismatch for $($latest.zip): got $hash" }

    $staging = Join-Path $work 'files'
    Expand-Archive -Path $zip -DestinationPath $staging
    if (-not (Test-Path (Join-Path $staging 'manifest.json'))) { throw 'The zip has no manifest.json' }

    # Copy every file except manifest.json first, then manifest.json last:
    # the extension reloads when it sees the new version in manifest.json,
    # so everything it needs must already be in place.
    Get-ChildItem -Path $target -Force | Where-Object { $_.Name -ne 'manifest.json' } |
      Remove-Item -Recurse -Force
    Get-ChildItem -Path $staging -Force | Where-Object { $_.Name -ne 'manifest.json' } |
      Copy-Item -Destination $target -Recurse -Force
    Copy-Item -Path (Join-Path $staging 'manifest.json') -Destination $manifestPath -Force

    Write-Log "Updated $(if ($installed) { $installed } else { 'nothing' }) -> $($latest.version)."

    # Keep the helper scripts current too (best effort).
    foreach ($pair in @(@('update.ps1', $Root), @('native-host.ps1', (Join-Path $Root 'native-host')))) {
      if (Test-Path $pair[1]) {
        try { Invoke-WebRequest -Uri ($BaseUrl + $pair[0]) -OutFile (Join-Path $pair[1] $pair[0]) }
        catch { Write-Log "Could not refresh $($pair[0]): $($_.Exception.Message)" }
      }
    }
    # Launchers from v0.3/v0.4 passed Chrome's arguments on to the helper, which
    # broke "Update now" (they were bound as the install folder). Drop them.
    $launcher = Join-Path (Join-Path $Root 'native-host') 'native-host.cmd'
    if ((Test-Path $launcher) -and ((Get-Content $launcher -Raw) -match '%\*')) {
      try {
        Set-Content -Path $launcher -Encoding Ascii -Value ((Get-Content $launcher) -replace '\s*%\*', '')
        Write-Log 'Fixed the Update now launcher.'
      }
      catch { Write-Log "Could not fix the Update now launcher: $($_.Exception.Message)" }
    }
  }
  finally {
    Remove-Item -Recurse -Force -Path $work -ErrorAction SilentlyContinue
  }
}
catch {
  Write-Log "Update failed: $($_.Exception.Message)"
  exit 1
}
