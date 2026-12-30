# TESTNET confirmed-fill daily loss enforcement (issue #75, finding 3)

Scope: Delta India TESTNET unattended entries only. No API schema, migrations,
release configuration, historical fact changes, real credentials or venue writes
are necessary. PAPER/BACKTEST/LIVE and protective exit authority are unchanged.

## Metric and units

`maxDailyLoss` for a qualified linear perpetual is in its proven settlement
currency, not an inferred INR or USD conversion. On each UTC day count:

* magnitude of each negative gross realized P&L from confirmed closing
  quantities; prior-day inventory is replayed to calculate its exact basis;
* each explicitly proven, nonnegative actual trading fee on its fill date,
  including entry fills (no inferred fee rates or missing fee-as-zero);
* current negative mark-to-market P&L of the remaining attributed position.

Profitable fills, positive mark-to-market and rebates do not offset losses.
The threshold triggers at equality. This is deliberately a conservative loss
control, not net daily account or wallet P&L. Funding, transfers, rebates,
tax, currency conversion and unrelated/manual trades are not attributed to
the bot; they cannot be inferred from the fill journal. The existing UI P&L
report is not changed. `cumulative_loss` is not used to authorize entries.

Replay uses unrounded rational BigInt weighted-average cost: partial closes
retain basis; any residual after a non-reduce-only reversal starts at the
reversal price. A reduce-only fill cannot open or reverse inventory.
Nothing is derived from Delta's optional `new_position.realized_pnl` snapshot.

## Proof and failure behavior

* Validate vanilla linear, underlying-denominated contract multiplier and
  equal quote/settlement asset in historical fill product metadata and fresh
  catalogue. Require explicit settlement symbol and
  `meta_data.total_commission_in_settling_asset`. Require exact decimal source
  text: use existing lossless wire reader for new intent reconciliation
  (including JSON numeric fields) and snapshot price/metadata.
* A verified wallet owner must match the enrolled venue binding. Existing
  immutable submitting events carry the verified account/generation,
  admission time, currency, multiplier and flat genesis. Terminal receipts
  carry confirmed account binding. Credentials may rotate within the same
  verified venue account, but evidence from another or unknown account is
  not reusable. No rewritten historical intent.
* Require scoped terminal intent/fill journal, immutable submitting and
  terminal receipt, exact fill IDs, matching order/product/side, quantity
  sum equal to observed executed quantity, nonambiguous timestamps.
  Verified no-fill margin rejection contributes nothing. Reconcile current
  attributed position quantity and exact venue entry basis against replay;
  require current mark for an open position.
* Before another candidate entry after genesis, complete paginated venue
  product history from that genesis must match every journaled fill exactly.
  Extra external/manual fills, truncated pages, missing facts, conflicting
  duplicates, metadata mismatch, unsupported semantics or non-proven legacy
  history blocks entries rather than assuming zero. Existing snapshots and
  local accounting cannot guarantee venue-side atomicity against concurrent
  external manual activity; no account-level realized P&L is claimed.
* Mark-triggered reduce-only exits run before accounting and retain existing
  authorization, exposure reconciliation and deployment rules. Missing proof
  alone does not change bot state. A proven breached UTC day stays durably
  halted; an open position stays protected and a flat proven-halted bot
  pauses as before. Interrupted pending evaluation remains conservative.
  At scheduled entry journaling require today's UTC clear fence and current
  verified identity/generation; reject stale-day entry authorization.

Strict proof is intentional: pre-change filled history cannot be certified
retrospectively by guessing identity, price precision, contract metadata or
fees. Where venue evidence does not support this narrow metric, entries are
unavailable until a separately reviewed evidence/remediation process.
Protective actions are not blocked by this specific accounting requirement.

Primary documentation:
[Delta Get Fills](https://docs.delta.exchange/#get-fills),
[Wallet transactions](https://docs.delta.exchange/#get-wallet-transactions),
[Delta realized P&L](https://www.delta.exchange/support/solutions?articleId=80001179464),
[Delta India USD/INR guide](https://guides.delta.exchange/delta-exchange-india-user-guide/account-setup/usd-inr-rate).
