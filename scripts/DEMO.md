# Local TradeAstra reviewer demo

Prerequisites are Windows, PowerShell 7.2+, Node 24, Docker Desktop with Compose and paired B14-A checkouts. The launcher uses a new isolated Compose project. Never reuse a production/shared cluster. Choose unused ports.

```powershell
Set-Location C:\workspace\predator
pwsh -File scripts/demo.ps1 -Frontend C:\workspace\BitbotUI -Install
pwsh -File scripts/demo.ps1 -Frontend C:\workspace\BitbotUI -Action status
pwsh -File scripts/demo.ps1 -Frontend C:\workspace\BitbotUI -Action stop
```

Open http://127.0.0.1:35789/Automation-page. Select fixture 1 and Paper bots. Create stopped bots and explicitly start them. All performance uses labelled simulation. The browser may close while the worker continues. No public deployment is configured.

Repeat `up` without `-Install` to reuse processes or restart stopped ones. PostgreSQL, its volume, wallet state and cursors persist. `stop` requests graceful worker shutdown before API shutdown and retains PostgreSQL. Use Docker Compose `stop` for this project after applications stop if the database must stop too. Never delete volumes to recover a failure.

Protected state lives in `%LOCALAPPDATA%\TradeAstra\tradeastra-review`. DPAPI fixture passwords can be decrypted only by the creating Windows identity. Keep this directory alongside the volume. Losing it requires owner-managed recovery or a new project, without overwriting the existing database. Logs remain in the protected directory and must not be published wholesale.

## Settings

`-Project` sets the isolated Compose/state identity. `-DatabasePort` defaults to 55539 and `-Port` to 35789. Paths and ports are persisted and must match on repeat calls. `-Frontend` is mandatory. `-Install` runs lockfile installs before building. Runtime switches `B11_OFFLINE_DEMO`, `B12_FUTURES_API`, `B13_BROKER_FIXTURE`, `B132B_OFFLINE_PAPER` and `B132B_FIXTURE=1` enable only fixtures. `B14_OPS_DIR` points children at protected stop/heartbeat files. No private broker secrets are read.

## Troubleshooting and topology

A failed setup command leaves the database intact. Check Docker availability and free ports, then retry. If an existing volume has no matching protected secrets, restore those files or select a fresh project. Do not rotate database credentials silently. `shutdown_pending` leaves processes for operator inspection rather than force-terminating them. Readiness failure cleans up owned child processes. A stale cursor or exhausted fixture is distinct from a stopped worker.

One loopback Node API serves the built React application. A separate Node continuous PAPER worker holds fenced database leases. Isolated BACKTEST/PAPER databases run inside one pinned PostgreSQL container. This is a reviewer topology. Production identity, ingress, secret management, data rights, monitoring, capacity and release approval remain separate gates.

## Comparable fixture run

To compare strategy decisions fairly, use one identical tape, frame, opening capital and pinned cost policy. Stop the dashboard worker first to avoid racing bounded advances. In the fixture environment from the legacy local setup, run `pwsh -File scripts/market-paper.ps1 -Action enroll -IdenticalTape -Resolution 5m -Capital 3200`, then start those IDs and advance/compare them. All four receive the same `up` tape. Strategies may legitimately produce different signals or no trades. Repeated enrollment intentionally creates separate wallets. The unified launcher keeps its generated passwords protected and does not export them to the terminal. Its browser workflow can select identical `up` scenarios for all four families.

`/_demo/health` checks loopback API liveness. `/_demo/ready` requires PAPER/BACKTEST identity connectivity and a worker heartbeat less than 15 seconds old. Heartbeats indicate loop activity. Financial reconciliation, protection, valuation freshness and exhausted fixture tapes remain separate scoped dashboard states. Readiness is not a release gate or a complete probe of every financial role.
