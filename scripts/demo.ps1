#requires -Version 7.2
[CmdletBinding()]
param(
    [ValidateSet('up','status','stop')][string]$Action = 'up',
    [Parameter(Mandatory)][string]$Frontend,
    [ValidatePattern('^[a-z][a-z0-9-]{1,40}$')][string]$Project = 'tradeastra-review',
    [ValidateRange(1024,65535)][int]$DatabasePort = 55539,
    [ValidateRange(1024,65535)][int]$Port = 35789,
    [switch]$Install
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows) { throw 'This launcher requires Windows and PowerShell 7.2+ (DPAPI).' }
$backend = Split-Path $PSScriptRoot -Parent
$Frontend = (Resolve-Path $Frontend).Path
$state = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "TradeAstra\$Project"
New-Item -ItemType Directory -Force $state | Out-Null
# Remove inherited access and permit only this Windows identity plus SYSTEM.
& icacls $state /inheritance:r /grant:r "$([Security.Principal.WindowsIdentity]::GetCurrent().Name):(OI)(CI)F" 'SYSTEM:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE) { throw 'Could not protect local state directory' }
$names = @('B03_ADMIN_PASSWORD','B03_PAPER_PASSWORD','B03_BACKTEST_PASSWORD','B04_PAPER_PASSWORD','B04_BACKTEST_PASSWORD','B07_PAPER_PASSWORD','B07_BACKTEST_PASSWORD','B08_PAPER_PASSWORD','B08_BACKTEST_PASSWORD','B09_BACKTEST_PASSWORD','B10_OPERATOR_PASSWORD','B10_FORWARD_PASSWORD','B12_LINEAR_PAPER_PASSWORD','B12_LINEAR_BACKTEST_PASSWORD')
$priorSecrets = @{}
foreach ($name in $names) { $priorSecrets[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$lock = $null
try { $lock = [IO.File]::Open((Join-Path $state 'launcher.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
catch { throw 'Another launcher invocation owns this project' }
function Invoke-Checked([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE) { throw 'Local setup command failed. Inspect sanitized command diagnostics.' }
}
function Read-ProcessRecord([string]$Name) {
    $file = Join-Path $state "process-$Name.json"
    if (-not (Test-Path $file)) { return $null }
    $record = Get-Content $file -Raw | ConvertFrom-Json
    $proc = Get-Process -Id $record.pid -ErrorAction SilentlyContinue
    if ($null -eq $proc -or $proc.StartTime.ToUniversalTime().Ticks.ToString() -ne $record.started) { return $null }
    return $proc
}
function Stop-Owned([string]$Name) {
    $proc = Read-ProcessRecord $Name
    if ($null -eq $proc) { return }
    New-Item -ItemType File -Force (Join-Path $state "stop-$Name") | Out-Null
    if (-not $proc.WaitForExit(20000)) { throw "shutdown_pending ($Name). Inspect worker health before manual intervention." }
}
function Start-Owned([string]$Name, [string[]]$Arguments) {
    if ($null -ne (Read-ProcessRecord $Name)) { return }
    $stop = Join-Path $state "stop-$Name"
    Remove-Item $stop -Force -ErrorAction SilentlyContinue
    $env:B14_OPS_DIR = $state
    $proc = Start-Process node -ArgumentList $Arguments -WorkingDirectory $backend -PassThru -RedirectStandardOutput (Join-Path $state "$Name.log") -RedirectStandardError (Join-Path $state "$Name.error.log")
    @{pid=$proc.Id;started=$proc.StartTime.ToUniversalTime().Ticks.ToString()} | ConvertTo-Json | Set-Content (Join-Path $state "process-$Name.json")
}
try {
    $settingsFile = Join-Path $state 'settings.json'
    if (Test-Path $settingsFile) {
        $settings = Get-Content $settingsFile -Raw | ConvertFrom-Json
        if ($settings.databasePort -ne $DatabasePort -or $settings.port -ne $Port -or $settings.backend -ne $backend -or $settings.frontend -ne $Frontend) { throw 'Project settings differ. Reuse original paths/ports or choose a new project.' }
    } else {
        @{databasePort=$DatabasePort;port=$Port;backend=$backend;frontend=$Frontend} | ConvertTo-Json | Set-Content $settingsFile
    }
    if ($Action -eq 'stop') {
        Stop-Owned 'worker'; Stop-Owned 'api'
        Write-Output 'Stopped owned application processes. PostgreSQL and all volumes retained.'
        return
    }
    if ($Action -eq 'status') {
        foreach ($name in @('api','worker')) { Write-Output "$name processRunning=$($null -ne (Read-ProcessRecord $name))" }
        try { $health = Invoke-RestMethod "http://127.0.0.1:$Port/_demo/ready" -TimeoutSec 3; $health | ConvertTo-Json -Depth 3 }
        catch { Write-Output 'API readiness unavailable' }
        return
    }
    if (($null -ne (Read-ProcessRecord 'api')) -or ($null -ne (Read-ProcessRecord 'worker'))) {
        if (($null -ne (Read-ProcessRecord 'api')) -and ($null -ne (Read-ProcessRecord 'worker'))) {
            try { Invoke-RestMethod "http://127.0.0.1:$Port/_demo/ready" -TimeoutSec 3 | Out-Null }
            catch { throw 'Existing processes are degraded. Inspect status and protected diagnostics before restarting.' }
            Write-Output "Already ready on http://127.0.0.1:$Port"; return
        }
        Stop-Owned 'worker'; Stop-Owned 'api'
    }
    $secretsFile = Join-Path $state 'fixture-secrets.json'
    if (Test-Path $secretsFile) { $secrets = Get-Content $secretsFile -Raw | ConvertFrom-Json -AsHashtable }
    else {
        # Never adopt an existing Docker database volume with newly generated credentials.
        $existing = & docker volume ls --filter "label=com.docker.compose.project=$Project" --format '{{.Name}}'
        if ($LASTEXITCODE -ne 0 -or $existing) { throw 'Existing volume or Docker unavailable. Recover original protected fixture state or choose a new project.' }
        $secrets = @{}
        foreach ($name in $names) {
            $bytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
            $secret = [Convert]::ToHexString($bytes).ToLowerInvariant() | ConvertTo-SecureString -AsPlainText -Force
            $secrets[$name] = ConvertFrom-SecureString $secret
        }
        $secrets | ConvertTo-Json | Set-Content $secretsFile
    }
    foreach ($name in $names) {
        $secure = ConvertTo-SecureString $secrets[$name]
        [Environment]::SetEnvironmentVariable($name, [Net.NetworkCredential]::new('', $secure).Password, 'Process')
    }
    $env:B03_HOST='127.0.0.1'; $env:B03_PORT=$DatabasePort.ToString()
    $env:F01_PICKS='1'; $env:B11_OFFLINE_DEMO='1'; $env:B12_FUTURES_API='1'; $env:B13_BROKER_FIXTURE='1'; $env:B132B_OFFLINE_PAPER='1'; $env:B132B_FIXTURE='1'
    $env:B11_PORT=$Port.ToString(); $env:B11_UI_DIST=Join-Path $Frontend 'dist'
    Push-Location $backend
    try {
        if ($Install) { Invoke-Checked 'npm.cmd' @('ci','--ignore-scripts','--no-audit') }
        Invoke-Checked 'docker' @('compose','-p',$Project,'-f','compose.postgres.yml','up','-d','--wait')
        Invoke-Checked 'node' @('db/scripts/admin.mjs','provision')
        Invoke-Checked 'node' @('db/scripts/admin.mjs','migrate')
        foreach ($script in @('provision-identity','provision-risk','provision-execution','provision-replay','provision-forward','seed-fixtures','seed-demo','provision-linear')) { Invoke-Checked 'node' @("db/scripts/$script.mjs") }
        Push-Location $Frontend
        try {
            if ($Install) { Invoke-Checked 'npm.cmd' @('ci','--ignore-scripts','--no-audit') }
            $env:VITE_B04_SESSION_API='1'; $env:VITE_B11_DEMO='1'
            Invoke-Checked 'npm.cmd' @('run','build')
        } finally { Pop-Location }
        foreach ($name in $names) {
            if ($name -in @('B03_ADMIN_PASSWORD','B03_PAPER_PASSWORD','B03_BACKTEST_PASSWORD')) { [Environment]::SetEnvironmentVariable($name,$null,'Process') }
        }
        Start-Owned 'api' @('--import','tsx','src/demo/server.ts')
        Start-Owned 'worker' @('--import','tsx','src/derivatives/continuous/cli.ts','dashboard-worker')
        $ready=$false
        for ($attempt=0;$attempt -lt 40;$attempt++) {
            try { Invoke-RestMethod "http://127.0.0.1:$Port/_demo/ready" -TimeoutSec 2 | Out-Null; $ready=$true; break } catch { Start-Sleep -Milliseconds 500 }
        }
        if (-not $ready) { Stop-Owned 'worker'; Stop-Owned 'api'; throw 'API readiness unavailable. Inspect protected api.error.log.' }
        Write-Output "Ready http://127.0.0.1:$Port/Automation-page (synthetic/mock PAPER only)"
    } catch {
        Stop-Owned 'worker'; Stop-Owned 'api'
        throw 'Demo setup failed. Inspect protected diagnostics. Existing database and volumes retained.'
    } finally { Pop-Location }
} finally {
    if ($null -ne $lock) { $lock.Dispose() }
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$priorSecrets[$name],'Process') }
}
