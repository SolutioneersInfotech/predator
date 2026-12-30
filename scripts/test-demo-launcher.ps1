# Windows-only mock orchestration test. No Docker, databases, npm or broker calls.
$ErrorActionPreference = 'Stop'
$project = 'ta-ci-' + [Guid]::NewGuid().ToString('N').Substring(0,12)
$frontend = Join-Path ([IO.Path]::GetTempPath()) $project
New-Item -ItemType Directory $frontend | Out-Null
function global:docker { $global:LASTEXITCODE = 0 }
function global:node { $global:LASTEXITCODE = 0 }
function global:npm.cmd { $global:LASTEXITCODE = 0 }
function global:Invoke-RestMethod { return @{ ready = $true } }
function global:Start-Process {
    param($FilePath,$ArgumentList,$WorkingDirectory,[switch]$PassThru,$RedirectStandardOutput,$RedirectStandardError)
    $name = if ($ArgumentList -contains 'src/demo/server.ts') { 'api' } else { 'worker' }
    $script = "while (-not (Test-Path (Join-Path `$env:B14_OPS_DIR 'stop-$name'))) { Start-Sleep -Milliseconds 100 }"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    return Microsoft.PowerShell.Management\Start-Process pwsh -ArgumentList '-NoProfile','-EncodedCommand',$encoded -PassThru
}
$launcher = Join-Path $PSScriptRoot 'demo.ps1'
$state = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "TradeAstra\$project"
try {
    & $launcher -Frontend $frontend -Project $project -Install
    $before = Get-Content (Join-Path $state 'process-api.json') -Raw
    $secretBefore = Get-Content (Join-Path $state 'fixture-secrets.json') -Raw
    & $launcher -Frontend $frontend -Project $project
    if ($before -ne (Get-Content (Join-Path $state 'process-api.json') -Raw)) { throw 'Repeated up replaced API' }
    if ($secretBefore -ne (Get-Content (Join-Path $state 'fixture-secrets.json') -Raw)) { throw 'Repeated up replaced secrets' }
    & $launcher -Frontend $frontend -Project $project -Action status
    & $launcher -Frontend $frontend -Project $project -Action stop
    foreach ($name in @('api','worker')) {
        $record = Get-Content (Join-Path $state "process-$name.json") -Raw | ConvertFrom-Json
        if (Get-Process -Id $record.pid -ErrorAction SilentlyContinue) { throw 'Owned process still running' }
    }
    & $launcher -Frontend $frontend -Project $project
    if ($secretBefore -ne (Get-Content (Join-Path $state 'fixture-secrets.json') -Raw)) { throw 'Restart replaced secrets' }
    & $launcher -Frontend $frontend -Project $project -Action stop
    Write-Output 'Mock install, repeat startup, status, graceful stop and restart passed'
} finally {
    & $launcher -Frontend $frontend -Project $project -Action stop
    Remove-Item $frontend -Recurse -Force
    Remove-Item $state -Recurse -Force
}
