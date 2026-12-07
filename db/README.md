# Disposable operational databases

Use the project Node version, Docker with Compose v2, and a fresh checkout. These commands create a local PostgreSQL 16.11 cluster with two databases, then install the foundation. Run from the repository root in Bash. Supply separate random values and keep them in this shell while the volume is in use.

```sh
npm ci --ignore-scripts --no-audit
export B03_HOST=127.0.0.1 B03_PORT=55439
B03_ADMIN_PASSWORD=$(openssl rand -hex 32)
B03_PAPER_PASSWORD=$(openssl rand -hex 32)
B03_BACKTEST_PASSWORD=$(openssl rand -hex 32)
export B03_ADMIN_PASSWORD B03_PAPER_PASSWORD B03_BACKTEST_PASSWORD
docker compose -f compose.postgres.yml up -d --wait
node db/scripts/admin.mjs provision
node db/scripts/admin.mjs migrate
```

Application processes receive only their own mode's connection settings. Administrative scripts accept an explicit loopback address and an explicit port value (1–65535). The cluster must be dedicated to this project. Provisioning refuses unrelated databases, restricts public connection privileges and creates separate SCRAM-authenticated app roles. Repeating provisioning leaves passwords and existing records intact. An existing volume requires its original credentials. Keep application-role credentials away from callers and treat authenticated request scope as server-owned.

The pinned image fixes both the PostgreSQL release and its registry digest. The locked node-postgres driver provides parameter binding, pool limits and string numeric decoding. Numbered SQL migrations expose PostgreSQL constraints, policies and transaction boundaries directly. An administrative advisory lock serializes installations per database. One transaction installs each file and records its SHA-256 in the restricted b03_admin schema. Deployment can retry a failed step from the last committed revision. A changed/missing committed migration fails validation. Apply new versions by adding the next numbered SQL file. Do not edit applied migrations. Repair data loss through verified backups and a separately reviewed restore.

## Integration verification

On a **fresh** volume, run `provision` and use `node db/scripts/rehearse.mjs` in place of the first `migrate`. It installs revision 001, rejects altered history, causes an intentional failure during 002, verifies DDL rollback, retries the upgrade and repeats installation in both databases. Ordinary re-runs on an initialized volume use `migrate`. The following commands explicitly install synthetic integration fixtures and run the database tests:

```sh
export B04_PAPER_PASSWORD="$(openssl rand -hex 32)"
export B04_BACKTEST_PASSWORD="$(openssl rand -hex 32)"
node db/scripts/provision-identity.mjs
export B07_PAPER_PASSWORD="$(openssl rand -hex 32)"
export B07_BACKTEST_PASSWORD="$(openssl rand -hex 32)"
node db/scripts/provision-risk.mjs
export B08_PAPER_PASSWORD="$(openssl rand -hex 32)"
export B08_BACKTEST_PASSWORD="$(openssl rand -hex 32)"
node db/scripts/provision-execution.mjs
export B09_BACKTEST_PASSWORD="$(openssl rand -hex 32)"
node db/scripts/provision-replay.mjs
export B10_OPERATOR_PASSWORD="$(openssl rand -hex 32)"
export B10_FORWARD_PASSWORD="$(openssl rand -hex 32)"
node db/scripts/provision-forward.mjs
node db/scripts/seed-fixtures.mjs
node db/scripts/seed-demo.mjs
node --import tsx --test --test-concurrency=1 integration/*.test.mjs
```

Stop with `docker compose -f compose.postgres.yml stop`. To destroy **this disposable project's data** after testing, run `docker compose -f compose.postgres.yml down -v`. Existing MongoDB startup, records, and credentials are outside these commands.

## Offline Alpha Lab demonstration

Use a disposable migrated cluster and the synthetic identities from the setup above. Enroll the BACKTEST-only replay role with a distinct generated password.

```sh
export B09_BACKTEST_PASSWORD="$(openssl rand -hex 32)"
node db/scripts/provision-replay.mjs
export B09_TENANT_ID=00000000-0000-4000-8000-000000000001
export B09_MEMBER_ID=00000000-0000-4000-8000-000000000002
node --import tsx src/backtest/cli.ts
```

The CLI prints the wallet, run and bot IDs at startup, then the synthetic result and its hash. Each new invocation creates a separate wallet by default. To resume after the previous worker's 30-second lease expires, set `B09_WALLET_ID`, `B09_RUN_ID` and `B09_BOT_ID` to those printed IDs and rerun with the same source revision. The CLI returns the stored result for an already completed or canceled run. All amounts, quotes, depths and executions come from the synthetic profile.

## Offline forward PAPER demonstration

Use the disposable cluster, fixtures and separate PAPER operator and forward-worker roles provisioned above. Run the demonstration with the existing synthetic member.

```sh
export B10_TENANT_ID=00000000-0000-4000-8000-000000000001
export B10_MEMBER_ID=00000000-0000-4000-8000-000000000002
node --import tsx src/paper/cli.ts
```

The harness creates a fresh stopped wallet with 1,000 virtual USD, starts the bot, acknowledges each deliberate daily feed gap, then pauses entries after confirmed fills. The worker continues monitoring quotes until the protective exit completes. The JSON result includes the wallet ID, lifecycle, remaining lots, holds and fee-inclusive equity. The wallet persists in the disposable PAPER database.

For a worker restart, retain the authenticated account scope and supply a fresh holder UUID after lease expiry. Continue from the last acknowledged sequence. The operator status method requires scope and a current injected timestamp. Duplicate envelopes return their receipt disposition. An unresolved execution or ledger discrepancy requires reconciliation before processing resumes. A missing observation remains recorded as a gap. After a fresh quote the controller may explicitly resume entries with the current revision.

## Loopback vertical-slice API

Use a fresh disposable cluster and the integration provisioning above. After applying migration 011 and seeding the synthetic identities, enroll the demo wallet grants and start the separate HTTP process.

```sh
node db/scripts/seed-demo.mjs
export B11_OFFLINE_DEMO=1 B11_PORT=35582
node --import tsx src/demo/server.ts
```

Use the exact origin `http://127.0.0.1:35582`. The fixture login switches between two synthetic tenants through the `X-TradeAstra-Demo` header (`first` or `second`). Keep the returned cookie and CSRF token in memory. Supply the cookie on later calls. Supply the exact Origin and `X-CSRF-Token` on writes. The automated harness handles the secure cookie explicitly over loopback.

| Step | API call and inputs |
|---|---|
| Get fixtures | POST `/api/v1/demo/session`. GET `/api/v1/demo/profile` for the exact experiment and PAPER draft. |
| Submit replay | POST `/api/v1/backtests` with the experiment and a fresh UUID Idempotency-Key. The operation resource ID is the run/account ID. |
| Run and inspect replay | POST `/api/v1/demo/backtests/{runId}/advance` with `{"count":64}` until complete. Read `/backtests/{runId}`, `/result` and `/fills` under `/api/v1`. |
| Create PAPER bot | POST the draft to the PAPER account's `/bot-previews`. POST `previewId` and `draftHash` to its `/bots` with a UUID Idempotency-Key and the quoted preview accountVersion in If-Match. |
| Start and pause | POST `{"desired":"running"}` to the bot's `/lifecycle` with a fresh UUID key and quoted bot revision in If-Match. Use `paused` to pause and `stopped` to stop. |
| Advance the feed | POST `/api/v1/demo/paper/{accountId}/advance` with `{"count":32,"acknowledgeGaps":true}` while running. This authorizes rearming entries through intentional daily fixture gaps. Pause after `/fills` shows an entry, then keep advancing with `{"count":32}`. Read `/portfolio`, `/risk/reservations`, `/risk/protection` and `/audit` under the PAPER account. |

Reuse the UUID and request when retrying a lifecycle change or confirmation. An advance processes at most 64 cuts and may return early. After a restart, retry an advance once the prior 30-second lease expires. Keep the source revision so the engine can resume its persisted cursor. The finite forward feed records a disconnect after the last observation. Market and portfolio facts use the synthetic clock. Each demo PAPER account accepts one deployment. Repeat enrollment with a fresh disposable cluster or the second identity.

Run the PostgreSQL-backed trace with `node --import tsx --test integration/vertical-slice.test.mjs`. It starts its own loopback listener and uses the first fixture's empty PAPER account.

## Paired TradeAstra browser demo

Check out the B11-B branch in both repositories. Run B11-A's disposable database setup and `node db/scripts/seed-demo.mjs` in Predator. Keep the generated local database settings in that same shell. Use a fresh fixture wallet for each complete browser demonstration.

From BitbotUI, install the lockfile and build the explicitly gated profile.

```sh
npm ci --ignore-scripts --no-audit
VITE_B04_SESSION_API=1 VITE_B11_DEMO=1 npm run build
```

From Predator, point the loopback runtime to the absolute build directory. It serves the HTML, hashed assets and authenticated API on the same origin.

```sh
export B11_UI_DIST=/absolute/path/to/BitbotUI/dist
export B11_OFFLINE_DEMO=1 B11_PORT=35583
node --import tsx src/demo/server.ts
```

Open `http://127.0.0.1:35583/`. Choose **Use fixture 1**, then open **Alpha Lab** to submit and advance a synthetic replay. Open **Automation Studio** to preview, confirm and start the separate PAPER bot. The checkbox authorizes gap acknowledgement only for the next **Advance synthetic feed** click. After a confirmed buy appears in **Portfolio Intelligence**, pause entries and continue advancing to observe the protective exit. Use **Risk Guardian**, **Profit Manager** and **Flight Recorder** to inspect the scoped record.

For automated Chromium verification, stop the standalone demo process and retain the populated, disposable PostgreSQL cluster with a fresh PAPER wallet. Install Python Playwright and make Chromium available. The script starts and restarts the local demo itself.

```sh
export B11_PREDATOR_ROOT="$PWD"
export B11_BROWSER_OUT=/absolute/path/to/screenshots
export B11_CHROMIUM=/usr/bin/chromium
python3 /absolute/path/to/BitbotUI/scripts/verify-vertical-slice.py
```

The browser harness exercises grant revocation against the disposable fixture wallet. Use a fresh disposable cluster for the next full run. The ordinary build and B04 session-only build remain available with their existing flags. The paired profile exposes only the synthetic B11-A operations.

## Delta India public market-data smoke

Run the adapter locally with Node 24 and the Predator lockfile installed. This opt-in harness prints transient public observations. Use it only when your local use is permitted. Public access does not establish permission for archival storage, UI redistribution, non-display calculations or strategy use.

```sh
B12_LOCAL_PUBLIC_SMOKE=1 B12_DELTA_ENV=india-production node --import tsx src/marketData/delta/smoke.ts
B12_LOCAL_PUBLIC_SMOKE=1 B12_DELTA_ENV=india-testnet node --import tsx src/marketData/delta/smoke.ts
```

The default profile selects a discovered BTC perpetual, fetches four elapsed one-minute candles, and waits for a public top-of-book update. Set `B12_DATA_SYMBOL` to select another discovered quote-eligible product. If its candle schedule is unqualified, the harness reports history unavailable and still requests the quote. A network using an existing HTTPS proxy can opt in with Node's `NODE_USE_ENV_PROXY=1`. The harness inherits the existing proxy and TLS trust settings.

Run the offline provider checks with `node --import tsx --test tests/delta-market-data.test.mjs`. They use recorded public shapes and controlled clocks and transports. Production and testnet have independent data identities and sockets. B05 synthetic replay and PAPER execution keep their existing data source.
