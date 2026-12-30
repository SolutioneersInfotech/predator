# F03-B1 continuous multi-market PAPER

Baseline origin/testing 79805da7c9a122054c67069f0845685fab0c7c5d. Branch codex/build-f03b1-multimarket-paper.

Continuous enrollment now resolves the existing synthetic catalogue and strategy eligibility. Signed oil profiles retain Channel Breaker qualification only. Reference indices, unknown revisions and unsupported strategies fail explicitly. Existing crypto cadence and tape remain compatible. No external execution capability is added.

Dated tapes omit perpetual funding and index fixings. They supply causal expiry/cash-settlement and confirmed-flat gold successor rollover events to the existing durable futures runner and ledger. Migration 021 extends the restricted enrollment routine and registers the pinned gold successor specification. The continuous source gate also admits expiry, roll and halt events through its existing lease/ownership checks. Historical migrations and financial routines are unchanged. Existing ticks, multipliers, margin, risk, accounting, fencing and restart behavior remain authoritative.

Sessions are explicitly synthetic continuous observation sessions. The 252-day catalogue convention scales intraday annualization for non-crypto profiles. Actual venue calendars, holidays, delivery and real data qualification remain unsupported. Enrollment starts with catalogue serial 1. Gold has one pinned successor. Other dated contracts settle without automatic renewal. Signed-price domains retain the existing engine semantics, while this tape generates positive fixture prices.

Checks include TypeScript build, five continuous unit tests, existing PostgreSQL crypto lifecycle regression, new multi-market enrollment/restart/rollover PostgreSQL integration, fresh migration rehearsal, reproducible contract generation, secret scan and diff checks. Only focused suites run. B09 files and hashing are unchanged. Independent targeted review found no financial/fencing blocker. Its requested confirmed-fill assertion is included in the PostgreSQL test. An independent executable comparison matched 12,000 crypto events across six resolutions against origin/testing. Operational containment and LIVE approval remain open.

Actual model gpt-6.1-sol. Effective reasoning and session metadata unavailable. No AGENTS.md changes required.

## Final regression validation

Compared against origin/testing at 79805da7c9a122054c67069f0845685fab0c7c5d. Expanded coverage starts and advances all eight enrolled profiles, rejects signed-domain strategy mismatches and reference indices, requires actual strategy-generated fill fees, and checks gold restart/rollover plus silver cash settlement and post-expiry halt progression. Unit boundary checks cover expiry, rollover and terminal halts at all six supported resolutions.

Confirmed regression corrected in the runner: the finite dated tape's post-expiry halt was rejected by the administrative halt gate. The exception requires a pinned, leased continuous synthetic run, an expired dated contract with no successor, confirmed flat holdings and no active order. Existing cancellation authorization remains intact. Independent review found no blocker in this correction.

Executed checks:
- Build and generated futures contract compatibility passed; contract bytes unchanged.
- Eighteen focused unit tests passed across continuous tapes, market frames, PAPER matcher and B01 containment.
- Five PostgreSQL regressions passed across continuous PAPER, fixture-market and market-PAPER boundaries. Fixture comparison, private enrollment, execution, partial fills, funding, liquidation, paused protection, tenant isolation and lease fencing passed.
- Three PostgreSQL B09 replay tests passed, including baseline economic result equivalence, rollback/restart, future perturbation, cancellation and expired-cut rollback. The idle recovery diagnostic recorded a 44.495-second idle interval, maximum atomic cut 268 ms and zero lock waiters; authorized reclaim succeeded.
- Fresh cluster migration rehearsal passed, including rollback, checksum and repeat application checks.
- Explicit 020-to-021 incremental upgrade and repeated migration passed in BACKTEST and PAPER. The fixture enrollment/comparison wrapper and execution wrapper retained byte-identical PostgreSQL function definitions.
- Secret scans and diff checks passed.

The added unsupported-profile assertions were corrected to capture synchronous validation exceptions. An initial local harness port collision was resolved using separate disposable ports. No application behavior was bypassed. Existing databases and volumes were preserved.

The final expanded PostgreSQL multi-market test passed after the terminal-halt correction. All eight profiles processed events; gold completed strategy-fill/restart/expiry/rollover and silver completed strategy-fill/cash-settlement/terminal-halt paths. This is nine passing PostgreSQL tests across the focused suites in total. Venue calendars, real-data activation, broader successors and LIVE remain outside this synthetic validation.
