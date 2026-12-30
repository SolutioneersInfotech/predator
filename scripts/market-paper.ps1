param(
    [ValidateSet('demo','enroll','start','pause','resume','stop','advance','compare')]
    [string]$Action = 'demo',
    [switch]$IdenticalTape,
    [string[]]$BotIds,
    [ValidateSet('1m','5m','15m','30m','1h','1d')][string]$Resolution = '5m',
    [ValidateRange(3200,100000)][int]$Capital = 3200,
    [ValidateRange(1,12)][int]$Batch = 12
)
$ErrorActionPreference = 'Stop'
function Invoke-MarketPaper {
    $json = & node --import tsx src/derivatives/continuous/cli.ts @args
    if ($LASTEXITCODE -ne 0) { throw 'Offline PAPER command failed' }
    $json | ConvertFrom-Json
}
if ($env:B132B_OFFLINE_PAPER -ne '1') { throw 'Set B132B_OFFLINE_PAPER=1 for fixture-only PAPER' }
if ($Action -in @('demo','enroll')) {
    $scenarios = if ($IdenticalTape) { @('up','up','up','up') } else { @('up','down','up','rangeHigh') }
    $BotIds = @(foreach ($i in 1..4) {
        (Invoke-MarketPaper fixture-enroll "TA-00$i.futures@1" $Resolution $Capital $scenarios[$i-1]).id
    })
}
if (!$BotIds -or $BotIds.Count -gt 4) { throw 'Supply one to four fixture bot IDs' }
$joined = $BotIds -join ','
if ($Action -eq 'enroll') { return $BotIds }
# Verify the complete set before changing any lifecycle state.
Invoke-MarketPaper compare $joined | Out-Null
if ($Action -eq 'demo') {
    foreach ($id in $BotIds) { Invoke-MarketPaper start $id | Out-Null }
    foreach ($n in @(12,6)) {
        $progress = Invoke-MarketPaper advance $joined $n
        if ($progress | Where-Object { $_.advanced -ne $n }) { throw 'Worker busy or cursor changed' }
    }
    foreach ($id in $BotIds) { Invoke-MarketPaper pause $id | Out-Null }
    $final = Invoke-MarketPaper advance $joined 12
    if ($final | Where-Object { $_.advanced -ne 6 }) { throw 'Incomplete PAPER demo' }
} elseif ($Action -eq 'advance') {
    Invoke-MarketPaper advance $joined $Batch | Out-Null
} elseif ($Action -ne 'compare') {
    foreach ($id in $BotIds) { Invoke-MarketPaper $Action $id | Out-Null }
}
Invoke-MarketPaper compare $joined | ForEach-Object {
    [pscustomobject]@{
        Origin=$_.origin; Bot=$_.id; Family=$_.manifest.variant; Scenario=$_.manifest.scenario
        State=$_.state; Feed=$_.feed; Cursor=$_.cursor; Signals=$_.signals; Orders=$_.orders; Fills=$_.simulatedFills
        Lots=$_.projection.signedLots; EquityUSD=$_.projection.equityUSD; Valuation=$_.projection.valuation
        RealizedUSD=$_.projection.realizedUSD; UnrealizedUSD=$_.projection.unrealizedUSD
        FeesUSD=$_.metrics.feesUSD; FundingUSD=$_.metrics.fundingUSD; FundingStatus=$_.projection.perpetualRisk.fundingStatus
        NetUSD=$_.metrics.netPnlUSD; Drawdown=$_.metrics.drawdown; WinRate=$_.metrics.winRate
        Liquidation=$_.projection.perpetualRisk.liquidationState; Stop=$_.protection.stop
    }
}
