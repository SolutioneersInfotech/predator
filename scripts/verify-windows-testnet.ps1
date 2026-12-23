$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Join-Path $env:RUNNER_TEMP "tradeastra-testnet-$([Guid]::NewGuid())"
New-Item -ItemType Directory $root | Out-Null
$archive = npm pack @embedded-postgres/windows-x64@16.11.0-beta.16 --silent --pack-destination $root
tar -xzf (Join-Path $root $archive) -C $root
$bin = Join-Path $root 'package/native/bin'
$data = Join-Path $root 'data'
$env:B03_HOST = '127.0.0.1'
$env:B03_PORT = '55491'
foreach ($name in @(
  'B03_ADMIN_PASSWORD','B03_PAPER_PASSWORD','B03_BACKTEST_PASSWORD',
  'B04_PAPER_PASSWORD','B04_BACKTEST_PASSWORD','B09_BACKTEST_PASSWORD',
  'B10_OPERATOR_PASSWORD','B10_FORWARD_PASSWORD','B12_LINEAR_PAPER_PASSWORD','B12_LINEAR_BACKTEST_PASSWORD',
  'B15_PAPER_ONBOARDING_PASSWORD','B15_BACKTEST_ONBOARDING_PASSWORD','TA_TESTNET_SECRET_KEY'
)) {
  [Environment]::SetEnvironmentVariable($name, [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))
}
$pwfile = Join-Path $root 'init-password'
[IO.File]::WriteAllText($pwfile, $env:B03_ADMIN_PASSWORD)
try {
  & (Join-Path $bin 'initdb.exe') -D $data -U postgres --auth-host=scram-sha-256 --pwfile=$pwfile -A scram-sha-256
  Remove-Item -LiteralPath $pwfile
  & (Join-Path $bin 'pg_ctl.exe') -D $data -l (Join-Path $root 'postgres.log') -o '-h 127.0.0.1 -p 55491' -w start
  node db/scripts/admin.mjs provision
  node db/scripts/admin.mjs migrate
  node db/scripts/provision-identity.mjs
  node db/scripts/provision-replay.mjs
  node db/scripts/provision-forward.mjs
  node db/scripts/seed-fixtures.mjs
  node db/scripts/seed-demo.mjs
  node db/scripts/provision-linear.mjs
  node db/scripts/provision-onboarding.mjs
  node --import tsx --test --test-concurrency=1 integration/testnet-storage.test.mjs integration/standard-runtime.test.mjs
} finally {
  if (Test-Path -LiteralPath (Join-Path $data 'postmaster.pid')) {
    & (Join-Path $bin 'pg_ctl.exe') -D $data -m fast -w stop
  }
  if (Test-Path -LiteralPath $pwfile) { Remove-Item -LiteralPath $pwfile }
}
