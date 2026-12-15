# F03-B1 continuous multi-market PAPER

Baseline origin/testing 79805da7c9a122054c67069f0845685fab0c7c5d. Branch codex/build-f03b1-multimarket-paper.

Continuous enrollment now resolves the existing synthetic catalogue and strategy eligibility. Signed oil profiles retain Channel Breaker qualification only. Reference indices, unknown revisions and unsupported strategies fail explicitly. Existing crypto cadence and tape remain compatible. No external execution capability is added.

Dated tapes omit perpetual funding and index fixings. They supply causal expiry/cash-settlement and confirmed-flat gold successor rollover events to the existing durable futures runner and ledger. Migration 021 extends the restricted enrollment routine and registers the pinned gold successor specification. The continuous source gate also admits expiry, roll and halt events through its existing lease/ownership checks. Historical migrations and financial routines are unchanged. Existing ticks, multipliers, margin, risk, accounting, fencing and restart behavior remain authoritative.

Sessions are explicitly synthetic continuous observation sessions. The 252-day catalogue convention scales intraday annualization for non-crypto profiles. Actual venue calendars, holidays, delivery and real data qualification remain unsupported. Enrollment starts with catalogue serial 1. Gold has one pinned successor. Other dated contracts settle without automatic renewal. Signed-price domains retain the existing engine semantics, while this tape generates positive fixture prices.

Checks include TypeScript build, five continuous unit tests, existing PostgreSQL crypto lifecycle regression, new multi-market enrollment/restart/rollover PostgreSQL integration, fresh migration rehearsal, reproducible contract generation, secret scan and diff checks. Only focused suites run. B09 files and hashing are unchanged. Independent targeted review found no financial/fencing blocker. Its requested confirmed-fill assertion is included in the PostgreSQL test. An independent executable comparison matched 12,000 crypto events across six resolutions against origin/testing. Operational containment and LIVE approval remain open.

Actual model gpt-6.1-sol. Effective reasoning and session metadata unavailable. No AGENTS.md changes required.
