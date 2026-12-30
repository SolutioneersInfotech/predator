# D02 · Financial ledger and acceptance vectors

## Units and bookkeeping

Store bounded decimal amounts strictly inside ±10²⁰, with at most 18 fractional digits. The SQL domain rejects excess scale, infinities and NaN. Compute intermediates with arbitrary-precision decimals or exact rational arithmetic, including dividend allocation and inverse contracts. Reject results that exceed the storage range or an unsupported venue precision. Use positive bigint lots, signed side, quantity = lots × pinned lot step, then apply the spec's payoff convention and contract multiplier. Preserve fee currency and venue execution precision. A changed lot step requires a verified conversion and position rebase before resuming. Never add counts from incompatible lot sizes.

Use explicit tick/lot validation on source executions. Quarantine off-grid facts while retaining source evidence. Quantize new orders only under an explicit policy: round size toward zero, round price to the valid tick without worsening an authorized limit, then recheck exposure, margin and minimum order. Ceil required collateral to its settlement quantum. Use round-half-even to currency quantum for derived postings and FX reports, carrying exact rational residuals across partial lot closes. Allocate the remaining cost basis on the final close. Reject or separately reconcile a provider charge whose precision exceeds the verified posting quantum. Use an explicit rounding book for documented settlement differences. Never balance unrelated postings with rounding.

Each journal is one event with signed debit-positive postings. For every (tenant, account, journal, currency), sum(delta) = 0. Line numbers are unique. Postings and header share one writing transaction. Append-only triggers, privileges and the deferred balance check seal it. No cross-currency summation. Operational cash available/reserved/collateral, inventory basis, external capital, realized income, fees, financing, funding and FX clearing are distinct books. Credit income increases reported profit. An economic source key is unique for each event component (e.g. fill ID + fee currency). Publish holdings and balances from facts or projections with a checked watermark. A fill is a quantity fact. A cash journal is a value fact. Never add both to account equity twice.

## Event rules

| Confirmed event | Native postings and quantity consequence |
|---|---|
| External deposit / withdrawal | Debit available and credit external capital on deposit, reverse signs on withdrawal. Pending transfers stay outside settled cash. Verify ownership and available funds. |
| Cash or initial margin reservation | Debit reserved, credit available. On release debit available, credit reserved. Remaining reserve bounds future work. Exit-lot holds encumber attributed lots and do not create a cash journal. |
| Spot / cash-settled equity purchase | Debit inventory basis and credit reserved/available at executed cost in quote currency. Add attributed base units/shares to FIFO lots. Book fees separately. For physical settlement lag, exclude unsettled proceeds from spendable cash until confirmation or block the product pending a settlement subledger. |
| Sale / partial close | Debit cash proceeds, credit inventory at consumed FIFO basis, credit gain or debit loss to realized. Shorts require a verified borrow/cover and collateral policy. Disable new shorts for unsupported instruments. |
| Futures/perpetual entry | Post collateral movement (debit collateral, credit reserved) when confirmed. Track contract lots and entry basis. Margin is an asset transfer. Derivative notional is exposure, never a cash purchase. |
| Linear derivative exit / variation settlement | Long P&L = quantity × multiplier × (exit minus last settled basis). Reverse sign for shorts. Debit cash and credit realized for gains, reverse for loss. Release collateral separately on confirmation. Record daily variation and reset settled basis once to avoid double-counting at exit. |
| Inverse payoff | Require positive entry/exit and a verified fixed quote-value multiplier. Long base-currency P&L = contracts × face value × (1/entry − 1/exit). Reverse for shorts. An unverified quanto or margin formula blocks admission. Linear commodity contracts may cross zero when explicitly allowed. |
| Fees / rebates, funding, financing | Debit fees/funding/financing and credit cash for costs. Reverse signs for receipts. Accrue only against a uniquely identified authoritative event with effective time. Fee in a held crypto asset also reduces its native quantity and requires a linked disposal/value fact under the verified cost policy. |
| FX conversion | Book two balanced pairs against fx_clearing, one in each native currency. Preserve deal rate, amounts, fees and dated rate source. Base-currency translation uses pinned fx_fix. Separate translation effects from trading P&L. |
| Mark, correction, external adjustment | Unrealized = eligible marked exit value less remaining basis with the product payoff and side. Persist dated projections with freshness. A bust reverses original allocations, charges and journals by reference. Re-evaluate dependent FIFO matches from the affected effective sequence, append compensating adjustments and rebuild current projections before unlocking. Preserve both event time and discovery time. Never erase original executions. |

## Numerical acceptance fixtures (proposed)

**Cash equity, partial fills and cancellation.** USD quantum .01, shares and multiplier 1. Deposit 1,000 (available +1,000, external −1,000). Reserve 330 for three shares (reserved +330, available −330). Buy two at 100 then one at 102. The first fill posts inventory +200, reserved −200, the second +102/−102. Hold the unspent 28 through terminal reconciliation, then release it. Post total fee 0.03 (fees +0.03, available −0.03). Ending available 697.97, reserved zero, three shares with basis 302. If the last share instead cancels with authoritative cumulative fill two, release 130, keep basis 200 and book only confirmed fees.

**Parent allocation and realizations.** For planned A:B lots of 2:1, on awarded lot k choose largest k × planned / total − already_awarded among eligible children, then stable bot ID. Awards are A,B,A across either fill batching. First fill gives A and B one each at 100. Last share is A's at 102. Split the first fill fee .01 at equal notional by floor absolute quantum then largest fractional residual, stable bot ID breaking ties (A .01, B .00). Second fill fee .02 belongs to A. Reverse signs after allocation for rebates. At mark 105 unrealized = 315 − 302 = 13 before closing costs. Sell one A share at 110, consuming A's oldest basis 100. Journal available +110, inventory −100, realized −10. Available 807.97, basis 202, two shares, gross realized +10, fees .03, unrealized +8 at 105. Equity 1,017.97. Replaying a duplicate fill must leave every total unchanged.

**Margin and unusual prices.** Deposit USD 2,000. Reserve 500 then transfer 500 from reserved to collateral. One linear future, multiplier 100 per price point, moves from −5 to −3. Long settlement gain is +200 (available +200, realized −200). Closing releases 500 from collateral. Ending cash 2,200, position zero. Using absolute prices or a spot purchase at −500 would give the wrong result. For a perpetual, charge funding 1.25 then financing .40 on independent references: available −1.65, funding +1.25, financing +.40. A duplicate funding event has no additional effect. Inverse vector: one 100 USD contract from 10,000 to 12,500 pays .002 base units to the long before costs.

**FX and reversal.** Exchange USD 100 for INR 8,300. USD available −100 and clearing +100, INR available +8,300 and clearing −8,300. With USD reporting at 83 INR/USD the translation is 100 USD. Without a verified rate, retain native balances and show base valuation unavailable. Correct an erroneous .40 financing charge with an exact inverse referencing its journal, then book the independently confirmed .35 replacement. Net expense .35. Duplicate reversal fails uniqueness. Exact inversion covers original book, currency and amount for every line, verified by the correction routine.

**Shared account and protective exits.** Two credentials resolving to the same venue account share one account row. With 100 available, concurrent requests for 80 must not both reserve 80. Under distinct cuts the first succeeds and the second is denied or downsized according to its pinned policy. For same-cut eligible same-priority demands, apply D01-R budgeted pro-rata, stable remainder rule and recheck collateral at final lots. On a netted flat account defer opposing new entries. A reducing bot can close only its free attributed lots. For seven long lots with three already reserved to close, concurrent protective and manual exits can reserve at most four additional lots together. Hedged long seven and short seven has zero net and fourteen gross. Track both venue legs and reconcile each. An unmatched external buy of two posts two to the unattributed bucket and freezes affected risk until provenance and basis reconcile.

## Invariants for future SQL verification

All checks use a verified tenant/mode context. Each query should return zero rows on the stated fixtures.

```sql
SELECT tenant_id,account_id,journal_id,ccy FROM ta.posting
GROUP BY 1,2,3,4 HAVING sum(delta)<>0;

SELECT f.tenant_id,f.account_id,f.fill_id FROM ta.fill f
LEFT JOIN ta.fill_alloc a USING(tenant_id,account_id,fill_id)
GROUP BY f.tenant_id,f.account_id,f.fill_id,f.lots HAVING coalesce(sum(a.lots),0)<>f.lots;

SELECT c.tenant_id,c.account_id,c.fill_id,c.ccy FROM ta.fill_fee c
LEFT JOIN ta.fee_alloc a USING(tenant_id,account_id,fill_id,ccy)
GROUP BY c.tenant_id,c.account_id,c.fill_id,c.ccy,c.charge HAVING coalesce(sum(a.charge),0)<>c.charge;

WITH h AS (SELECT tenant_id,account_id,ccy,sum(remaining) v FROM ta.reservation
 WHERE kind IN ('cash','margin') GROUP BY 1,2,3),
 b AS (SELECT tenant_id,account_id,ccy,sum(delta) v FROM ta.posting WHERE book='reserved' GROUP BY 1,2,3)
SELECT tenant_id,account_id,ccy FROM h FULL JOIN b USING(tenant_id,account_id,ccy)
WHERE coalesce(h.v,0)<>coalesce(b.v,0);
```

Also assert matched plus remaining lots per opening fill allocation equal its confirmed quantity after busts, account position equals signed active fills plus verified openings, attributed plus unattributed equals each broker leg, realized plus unrealized plus signed costs reconciles equity changes net of external flows and FX effects. A confirmed external fill that violates a prior limit remains a financial fact. Freeze admission and reconcile the shortfall instead of discarding the fill.
