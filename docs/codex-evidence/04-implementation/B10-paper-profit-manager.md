# B10 · Forward PAPER and Profit Manager

Baseline `a7c7a7f573da8662f982167d62f190ccae03ba11`. Implementation `7bb30199bb6bf61020af677dfe33a959fc774834`. R12 and R15 remain partial.

## Operating boundary

One synthetic crypto spot instrument, CR-01, one bot and one virtual USD wallet per account. The operator enrolls a stopped bot with a single balanced deposit. Start, pause, resume and stop require active membership, scoped control authority and the expected bot revision. A separate fenced worker can supervise inventory while the bot is paused or stopped. Its only connection is to loopback PostgreSQL in `ta_paper`. [Demo and setup](../../../db/README.md#offline-forward-paper-demonstration) · [PAPER composition](../../../src/paper/store.ts) · [Migration 010](../../../db/migrations/010-forward-paper.sql)

The worker commits one sequenced receipt, feature and strategy state, simulator obligations, ledger effects and protection checkpoint in an account-locked transaction. Identical retries return their disposition. Conflicting identities and rewinds fail. Stale observations remain evidence. A sequence gap, stale feed or disconnect latches entry inhibition. A fresh quote and authorized command are required to re-enable entries. Missed strategy slots advance only through bounded non-executable checkpoints. [Forward intake](../../../src/paper/engine.ts)

Confirmed buys arm the initial ATR stop. Each tranche can tighten the common long stop. Available closes ratchet the stop using current ATR and an upward tick bound. Fresh executable bids monitor that level between closes. A trigger latches a reduction until flat, including after partial execution or order expiry. B07/B08 authorize, reserve, simulate and account for the remaining lots. An unresolved execution blocks advancement. B11 can read lifecycle/revision, receipt cursor, gap, reconciliation, local coverage, stop, pending exit lots and the B08 portfolio at the requested clock. [Shared single-cut implementation](../../../src/backtest/processCut.ts)

## Verification

The independent execution reviewer identified recovery across skipped bars, stale-feed acknowledgement reuse, operator clock limits, incomplete valuation reporting, fill attribution identifiers and retry of residual strategy exits. The implementation preserves the first confirmed opening identity through FIFO partial closes, records completed campaign exits, and keeps pending reductions supervised. The reviewer inspected the fixes. The primary agent owned executable verification. [Integration tests](../../../integration/paper-engine.test.mjs)

The original B09 CLI was run from a separate checkout at the baseline. Its full result digest was `2b356ae4db28103538fadb3c28832d724b8c351f0665e90a96378e49552d6e60`. The regression compares the complete result after substituting only the baseline manifest hash. Current builds have their own source fingerprint. Independent-wallet and restart result hashes must still match exactly on the same build. [B09 regression](../../../integration/backtest-engine.test.mjs)

Local checks passed for TypeScript typechecking, the build, all 74 unit tests, reproducible generation against the BitbotUI client, and the current-tree and build-output signature scan. The PAPER integration suite uses a socket recorder and a configuration proxy to verify the worker only opens its loopback database connection and requests its disposable database configuration. It checks isolated funding, authorization, stale and duplicate inputs, fenced restart, partial fills, trailing protection and residual sell admission after expiry.

A fresh local PostgreSQL run passed all 39 integration tests with zero skips, including duplicate suppression, stopped supervision through restart, and a partially filled CR-01 reversal that expired and reserved only the residual lots. The standalone CLI processed 670 synthetic observations. With entries paused, the protective exit left zero lots, zero reserved USD and zero pending exit lots. Ending cash was 998.72 virtual USD, including 0.08 in fees. The feed-gap flag remained visible.

Both hosted workflows passed on the implementation SHA. [Contract foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47688646836) · [PostgreSQL foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47688646830)

## Deferred scope

The demo supplies an injected forward clock and synthetic envelopes. A hosting scheduler, feed acquisition, richer protection, multi-tier profit booking, multi-bot liquidity, real providers and B11 frontend integration remain open. B01 containment and canonical release gates still apply. LIVE remains disabled. Serving model and effort availability are recorded in the [model register](../MODEL-DECISIONS.md).
