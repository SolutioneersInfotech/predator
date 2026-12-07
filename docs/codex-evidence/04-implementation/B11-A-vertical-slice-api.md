# B11-A · First Vertical Slice Backend Integration

Baseline `596ae246b596087dd218ab65d656c8f7f0d7a58c`. Implementation `d03e7beb4db9dadf572d587c093f9a8e97c25e02` and subject-fence refinement `d5621d83dc87cb4f96ec5f8b4a233d51f1f5c57f`. R06, R17 and R19 remain partial.

## Frozen D03 operations

| Workflow | Operation IDs |
|---|---|
| Discover | `findInstruments`, `listStrategies`, `getStrategy`, `getEligibility`. The B04-A session, tenant, account and capability operations remain available. |
| Replay | `submitBacktest`, `getOperation`, `getRun`, `getRunResult`, `getRunFills`. Each run uses a separately funded BACKTEST wallet. |
| Deploy | `previewBot`, `confirmBot`, `listBots`, `getBot`, `setBotState`. Preview records immutable terms and a versioned expiry without funding. Confirmation funds the dedicated PAPER wallet and creates a stopped bot in one transaction. Start and resume require separate authorized lifecycle commands. |
| Inspect | `getPortfolio`, `getProtection` and `listFills` expose PAPER facts. `listReservations` and `getFlightRecorder` read either authorized demo mode. |

The local runtime binds to IPv4 loopback and verifies Host and Origin. It uses B04-A cookies, CSRF and verified fixture identity mappings. Session, active membership and mode-local grant locks cover commands, worker claims and financial cuts. Each mode uses its existing restricted database login. Demo-only profile and pump routes expose one pinned instrument, CR-01 configuration and finite synthetic feed. An advance caps work at 64 cuts and checks an elapsed deadline between atomic cuts. Durable cursors, leases and command receipts survive an app restart. Result and fill facts come from B09 and B10 in PostgreSQL. Authenticated pagination cursors expire after five minutes or server restart. [Startup and API walkthrough](../../../db/README.md#loopback-vertical-slice-api)

## Verification

Local checks passed for 74 unit tests, TypeScript typecheck, build, generated-client drift against BitbotUI, secret scanning and disposable PostgreSQL migration rehearsal. The authenticated PostgreSQL trace passed on the subject-fence refinement. It exercised BACKTEST enrollment and restart, a separate stopped-by-default PAPER deployment, concurrent idempotent commands, explicit start and pause, confirmed simulated entry and protective exit, balanced postings, CSRF rejection, grant and session revocation, scope denial, and cursor integrity. The test forced the abandoned lease's expiry to exercise takeover without waiting for its timer. [HTTP trace](../../../integration/vertical-slice.test.mjs)

Hosted contract and full PostgreSQL regression runs are linked for the latest application revision. [Contract foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47761000381) · [PostgreSQL foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47761000371)

## Review and boundaries

Independent review identified request-contract mismatches, command races, an operation disclosure/error path, pagination scope and gaps in revocation fencing. Fixes include original 412/428 preconditions, the frozen preview request shape, authenticated cursors, same-key replay, session and member locks, and mode-local grant locks for claims and cuts. Application commands retry PostgreSQL serialization failures within bounded attempts. The test harness records loopback-only socket activity and restricts runtime configuration access to its listed disposable connection settings.

The B11-B frontend, the rest of D03 (including edit previews, optional fill and audit filters, and live WebSocket projections), independent background scheduling, real provider discovery, production telemetry and operational containment remain gated. The demo allows one PAPER deployment per seeded account and one synthetic profile. LIVE remains disabled. [Model metadata](../MODEL-DECISIONS.md)
