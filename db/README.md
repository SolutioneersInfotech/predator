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
