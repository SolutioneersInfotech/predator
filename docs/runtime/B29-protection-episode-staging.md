# Staged TESTNET partial-entry protection episode

**Simulation only. No operational policy is enabled by this module.**
The user's selected staged policy is cancel the exact attributable entry
remainder, confirm terminal outcome and complete receipts, then protect only
the remaining attributable position. The durable breach is latched even if
the mark subsequently recovers. The selection does not authorize real venue
requests, a production flag, migration, or relaxation of deployment controls.

## Evidence and state boundaries

`stagedProtectionEpisode.ts` is an unwired pure decision function. Its only
caller is the disposable test fixture. It has no transport, secrets, database
connection, order submission or release control. It reuses existing strict
order capture / classification, exact scope+venue+generation and signed
snapshot receipt-seal checks, complete fill history from flat genesis, exact
weighted entry basis and terminal confirmed-fill replay. It refuses missing,
unowned, contradictory, stale or incomplete evidence, other positions/orders,
peer inventory, changed bot revision, revoked policy or authority, or a closed
gate. One known flat-genesis entry and at most one protective close are
supported in this first slice. Mixed historical nonterminal journals, partial
exit re-admission and broad or manual account exposure remain unverified.

A latch records the exact policy revision, scope, bot revision, entry client
and venue IDs, original breached mark/basis/lots, and a deterministic digest
of the qualifying cut. The fixture stores the immutable original cut and
re-verifies it before transitions. A change to current mark does not erase a
valid latch. Every accepted observation retains prior exact immutable raw
fill IDs and canonical digests; a terminal entry additionally freezes its
disposition and complete receipt-set digest. A later contradictory lookup or
erased/changed partial fill cannot cause progression or fake flatness. The
monotonic proof concerns **durably accepted episode transitions** (including
no-effect transitions for newly observed partial fills). It is not a durable
history of rejected gate/quota/authorization cuts or unchanged working
observations. Real integration therefore still needs the existing immutable
venue journal to retain every qualified received fill across those intervals;
the episode alone cannot replace it. The
pure decision's simulated effects are **not execution
authorization**. The fixture's durable CAS claims one exact cancellation or
one exact reduce-only suggestion before the fake venue can observe it.

| Phase | Evidence and possible simulated decision |
|---|---|
| latched | No effect until current owner/authority, policy, gate and quota plus exact working entry proof. Claim exact remainder cancellation once; if entry is already proven terminal, advance without cancellation. |
| cancel_claimed | No replay, even after a crash before external admission or lost response. Only terminal order with complete matching raw and projected receipts can advance. |
| entry_terminal | Require a genuinely newer coherent account cut after accepting the terminal entry, and separately captured exact-product position evidence after that cut. Its identity, size and entry basis must agree with immutable fill-derived residual and current account projection. If independently confirmed flat, complete. Otherwise claim one simulated reduce-only of the confirmed residual. |
| close_claimed | No second send. Exact same close client/side/size receipt, terminal disposition and complete fresh matched fills can prove completion. |
| complete | Verified flat terminal episode, no further side effect. |
| residual_requires_review | Terminal partial close left confirmed exposure, no automatic second close leg in this stage. |

Existing `processStop` explicitly leaves residual exposure for owner review,
and normal execution admission rejects pending-stop bots. Neither path is
changed or reused to bypass its safety fences. The existing canonical
execution lock serializes journal admissions; it is not a global invariant of
one unresolved intent. Episode uniqueness and owner fencing are therefore
tested explicitly in the fixture, not silently attributed to that lock.

## Rehearsal and limitations

The test-only generated PostgreSQL schema stores an episode JSONB row, immutable
breach cut, current fixture owner, current evidence and simulated effects.
Unique entry/active-product indexes and exact compare-and-swap revision/owner
checks serialize competing claims. A child process commits the durable claim
before independently admitting an effect into a synthetic venue table; its
current owner, unchanged current cut and gate are checked again under a row lock held through mock-effect commit. All receipts
come from synthetic fixtures through the actual capture and validation code.
Actual existing fixture PostgreSQL gate and emergency shared quota are
exercised, but its simulated venue admission is **not** a real exchange
idempotency or physical owner guarantee. Crash-after-claim uncertainty remains
held; absence of a response does not prove no send.

The representative scenario starts with an entry of ten lots, three confirmed
and seven outstanding when the mark breaches the stop. A mock cancellation
acknowledgement is lost; owner replacement recovers by observation, not replay.
Two late one-lot fills change the terminal canceled order's residual position
to five, while a newly sealed but lagging account position still reports three.
No protection claim is admitted until the full receipt set and independently
newer account and exact-product position captures corroborate five lots.
Recovered mark still respects the latch. A single simulated reduce-only close
of exactly five lots is claimed;
lost ACK and working partial close cause observation only. Terminal complete
receipts and flat inventory conclude the episode. The fixture additionally
rejects duplicate active episode ownership, old owner after a committed claim,
revoked/changed evidence before mock admission, stale/ambiguous cuts, actual
release gate and quota denial, and a crash before mock effect. A separate cancellation race fills all ten lots and only later confirmed ten lots can be protected. The scoped
negative terminal-partial case leaves exposure explicitly unresolved.

Before any activation, a separate reviewed additive database migration and
least-privilege operator/role model, real existing journal/reconciliation CAS
integration, physical process/supervisor ownership and key custody, current
per-bot policy grant and revocation semantics, exact TESTNET order capabilities,
venue-specific ACK/absence semantics and rate-budget admission remain necessary.
In particular, this staged fixture obtains fresh terminal observations for
each order in the coherent cut. Existing normal recovery does not necessarily
re-poll old terminal intents; actual integration must establish a bounded
provider-supported proof without silently broadening requests.

The official India [margined-position reference](https://docs.delta.exchange/#get-margined-positions)
documents that position changes can take up to ten seconds to appear and refers
to the separate [real-time product position endpoint](https://docs.delta.exchange/#get-position).
This stage uses only synthetic capture of an independently authenticated
exact-product result (scope from the signed request context; explicit
contradictory owner/product never accepted). It checks canonical lot size and
entry basis, fresh capture ordering, and agreement with the later coherent
account projection and complete fills. It does not fetch either endpoint or
establish atomic provider observations; actual TESTNET behavior and
authorized bounded request budgeting remain prerequisites. A successful HTTP
refresh alone is not evidence of current position size.

Official India [order types](https://guides.delta.exchange/delta-exchange-india-user-guide/trading-guide/order-types)
and [REST order reference](https://docs.delta.exchange/#orders) describe
market/IOC, reduce-only and single-order lookup/cancellation. They do not prove
TESTNET fill or partial-entry bracket behavior. Client order IDs are unique
among open orders, not documented lifetime deduplication. No venue-native
bracket, real order, automatic follow-up residual close, new runtime flag,
actual migration, or deployment safeguard change is included here.
