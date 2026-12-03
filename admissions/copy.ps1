param([string]$n)
# Copies one thing for the Sarvam website to the clipboard. Used by Copy-for-Admissions.bat.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
function College([string]$which) {
  try {
    $k = Get-Content -Raw -Encoding UTF8 (Join-Path $root 'knowledge.json') | ConvertFrom-Json
    $v = $k.college.$which
    if (-not $v -or $v -like 'TO FILL*') { $v = $k.college.name }
    if (-not $v -or $v -like 'TO FILL*') { return 'our college' }
    return $v
  } catch { return 'our college' }
}
switch ($n) {
  '1' { (Get-Content -Raw -Encoding UTF8 (Join-Path $root 'agent\1-instructions.txt')).Replace('{college}', (College 'name')) | Set-Clipboard; 'The agent instructions are copied.' }
  '2' { (Get-Content -Raw -Encoding UTF8 (Join-Path $root 'agent\3-greeting.txt')).Replace('{college}', (College 'short_name')).Trim() | Set-Clipboard; 'The greeting text is copied.' }
  '3' { (Get-Content -Raw -Encoding UTF8 (Join-Path $root 'agent\2-tool-description.txt')).Trim() | Set-Clipboard; 'The tool description is copied.' }
  '4' {
    $f = Join-Path $root 'tunnel-url.txt'
    if (-not (Test-Path $f)) { 'No tool URL yet. Double-click Start-Admissions.bat first and wait until it says it is running.'; break }
    (Get-Content -Raw $f).Trim() | Set-Clipboard; 'The tool URL is copied.'
  }
  '5' {
    $f = Join-Path $root '.env'
    if (-not (Test-Path $f)) { 'Not set up yet. Double-click Start-Admissions.bat first.'; break }
    ((Get-Content $f | Where-Object { $_ -like 'ADMISSIONS_TOKEN=*' }) -replace '^ADMISSIONS_TOKEN=', '').Trim() | Set-Clipboard
    'The password is copied. Only paste it into Sarvam, never anywhere else.'
  }
  default { 'Press a number from the list.' }
}
