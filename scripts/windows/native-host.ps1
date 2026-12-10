# LuckyPlans updater: Chrome native messaging host.
# The extension's "Update now" button sends {"command":"update"}; this runs
# update.ps1 (same as the hourly task) and answers {"ok","version","message"}.
# Registered for the current user by install.ps1; only the LuckyPlans
# extension ID may start it (allowed_origins in the host manifest).
# Protocol: each message is a 4-byte little-endian length, then UTF-8 JSON.
# Nothing else may be written to stdout.
# Chrome appends the caller's origin (and on Windows --parent-window=<n>):
# with positional binding off they land in $ChromeArgs, never in $Root.
[CmdletBinding(PositionalBinding = $false)]
param(
  [string]$BaseUrl = 'https://takeshi-su57.github.io/chrome-extension/',
  [string]$Root = (Join-Path $env:LOCALAPPDATA 'LuckyPlans'),
  [Parameter(ValueFromRemainingArguments = $true)] $ChromeArgs
)
$ErrorActionPreference = 'Stop'
$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()

function Read-Exactly([int]$Count) {
  $buffer = New-Object byte[] $Count
  $read = 0
  while ($read -lt $Count) {
    $n = $stdin.Read($buffer, $read, $Count - $read)
    if ($n -le 0) { return $null }
    $read += $n
  }
  return , $buffer
}

function Send-Message($Object) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($Object | ConvertTo-Json -Compress))
  $stdout.Write([BitConverter]::GetBytes([int32]$bytes.Length), 0, 4)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

try {
  $header = Read-Exactly 4
  if ($null -eq $header) { exit 0 }
  $body = Read-Exactly ([BitConverter]::ToInt32($header, 0))
  $request = [Text.Encoding]::UTF8.GetString($body) | ConvertFrom-Json

  if ($request.command -ne 'update') {
    Send-Message @{ ok = $false; message = "Unknown command: $($request.command)" }
    exit 0
  }

  $updater = Join-Path $Root 'update.ps1'
  if (-not (Test-Path $updater)) {
    Send-Message @{ ok = $false; message = "Updater missing at $updater. Run the install line again." }
    exit 0
  }

  # A child process, so update.ps1's own output and exit code stay off our stdout.
  $shell = (Get-Process -Id $PID).Path
  $output = & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $updater -BaseUrl $BaseUrl -Root $Root 2>&1
  $code = $LASTEXITCODE
  $manifest = Join-Path $Root 'chrome-extension\manifest.json'
  if (-not (Test-Path $manifest)) { $manifest = Join-Path (Join-Path $Root 'chrome-extension') 'manifest.json' }
  $version = if (Test-Path $manifest) { (Get-Content $manifest -Raw | ConvertFrom-Json).version } else { $null }
  $last = ($output | ForEach-Object { "$_" } | Where-Object { $_ } | Select-Object -Last 1)

  Send-Message @{ ok = ($code -eq 0); version = $version; message = $last }
}
catch {
  # Always answer: a host that exits without a reply shows Chrome's generic
  # "Error when communicating with the native messaging host".
  Send-Message @{ ok = $false; message = "Updater helper failed: $($_.Exception.Message)" }
}
