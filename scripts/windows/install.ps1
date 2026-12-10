# LuckyPlans Chrome extension: one-time setup on a Windows PC (no admin needed).
#   1. downloads the latest release to %LOCALAPPDATA%\LuckyPlans\chrome-extension
#   2. registers a scheduled task that checks for a new release every hour
#      and at sign-in
#   3. tells you how to load the folder in Chrome (once)
# Run again at any time to repair the setup. Uninstall: see docs/releasing.md.
param(
  [string]$BaseUrl = 'https://takeshi-su57.github.io/chrome-extension/'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root = Join-Path $env:LOCALAPPDATA 'LuckyPlans'
$target = Join-Path $root 'chrome-extension'
$updater = Join-Path $root 'update.ps1'
New-Item -ItemType Directory -Force -Path $root | Out-Null

Write-Host 'Downloading the updater...'
Invoke-WebRequest -Uri ($BaseUrl + 'update.ps1') -OutFile $updater

Write-Host 'Downloading the latest release...'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $updater -BaseUrl $BaseUrl
if ($LASTEXITCODE -ne 0) { throw "The first download failed; see $root\update.log" }

Write-Host 'Registering the hourly update task...'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$updater`" -BaseUrl $BaseUrl"
$hourly = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Hours 1)
$logon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
$task = @{
  TaskName    = 'LuckyPlans extension update'
  Action      = $action
  Settings    = $settings
  Description = 'Downloads new LuckyPlans Chrome extension releases.'
  Force       = $true
}
try {
  Register-ScheduledTask @task -Trigger $hourly, $logon | Out-Null
}
catch {
  # Some Windows setups only let an admin add a sign-in trigger; hourly is enough.
  Write-Host 'Sign-in trigger not allowed here; using the hourly check only.'
  Register-ScheduledTask @task -Trigger $hourly | Out-Null
}

Set-Clipboard -Value $target
Write-Host ''
Write-Host 'Done. Last step, once, in Chrome:' -ForegroundColor Green
Write-Host '  1. Open chrome://extensions'
Write-Host '  2. Turn on "Developer mode" (top right)'
Write-Host '  3. Click "Load unpacked" and choose this folder (already copied to your clipboard):'
Write-Host "     $target" -ForegroundColor Cyan
Write-Host 'Updates then arrive by themselves.'
