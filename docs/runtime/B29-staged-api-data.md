# B29 staged API data ports (not activated)

The staged factory accepts four separate loopback credentials only, using the
fixed roles/databases below. It rejects legacy B04/B09/B10/B12/B15 keys and
TESTNET keys, reused credential values and missing roles. Legacy factory
defaults and runtime registrations are unchanged. This is not production DDL
or an activation runbook; the native disposable fixture is the only role
provisioner in this slice.

| Lane | Scope | Purpose |
| --- | --- | --- |
| ta_paper_api_linear | ta_paper | Synthetic linear API and user-facing PAPER board operations |
| ta_backtest_api_linear | ta_backtest | Synthetic BACKTEST linear API |
| ta_backtest_api_replay | ta_backtest | B11 enrollment/read/fence and B09 replay claim/call/result |
| ta_paper_api_operator | ta_paper | B11 synthetic PAPER preview/confirm/lifecycle and scoped read |

Mixed producer/reader functions are not directly granted to the API role.
Six exact SECURITY DEFINER wrappers, owned by an isolated NOLOGIN role,
allow only read or list/detail. The owner may execute only the reviewed
underlying job functions, not tables, and the API role cannot assume it.
The factory exposes no producer claim/commit methods, nor direct linear
apply, TESTNET, raw credential reader, continuous worker or notice projector.

The existing deferred invoker triggers require limited SELECT during COMMIT.
Both B11 lanes require posting(tenant_id,account_id,journal_id,ccy,delta)
for check_book. Replay also requires all fill columns because allocation_totals
uses SELECT * into fill%ROWTYPE, plus exact columns in fill_alloc, fill_fee,
fee_alloc and venue_order; scoped key helpers and authorized() are required by
existing forced RLS. These are synthetic data only, not unscoped financial
readers. The API process remains a trusted transaction scope producer as in
the existing synthetic stores: GUC values are not a cryptographic identity
proof against a compromised process that knows other membership IDs.

Readiness pins exact role/database/functions/table/column ACL and rejects
unexpected effective privileges, role memberships, malformed wrapper bodies
and unexpected applicable RLS policies. No raw SQL parameter is accepted
from an HTTP caller. The trusted store factory uses a fixed statement map.
Actual production composition, complete route parity (including PAPER
demo forward pump, intentionally excluded because it needs worker privileges),
cross-UID permission provisioning, operator review, and cutover rehearsal
remain separate gates. No provider calls or real exchange orders are made.
