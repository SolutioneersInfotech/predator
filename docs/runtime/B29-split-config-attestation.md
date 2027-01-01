# B29 split environment candidate, revision 3 (not activated)

The existing GCP `tradeastra@.service` loads shared runtime and roles env
files under one service user. `runtime/config.ts` validates all seven legacy
DB passwords; `storage-readiness.ts` validates shared storage including TESTNET.
`runtime/api.ts` currently uses the TESTNET secret for the control service
and may fall back to it for workspace encryption; `worker.ts` shares the
operator for PAPER, TESTNET and scanner quota. The staged stable kernel still
uses the legacy operator and primary identity directory. None of these
behaviors, units or deployment checks are changed here.

The pure `attestSplitConfiguration` helper accepts exactly three explicit
operator-provided **protected maps**, each with `uid` and `env`. Never feed it
ambient process.env or treat its result as proof of the host, DB, runtime
configuration, sole physical owner, credential provenance or health. It
performs no I/O. It rejects unknown fields, including legacy B04/B09/B10/B12/B15
credentials, administrative/connection URL overrides and loader environment;
credentials must be distinct across and within profiles (no displayed hashes,
raw environment output or untrusted error text). Common mode is canonical GCP
loopback, PAPER only, one exact bounded DB port. Distinct proposed non-root UIDs
must be explicitly allocated (for example 2001–2003, not default system
useradd allocations below 1000), externally provisioned and independently verified. No credential
generation, command, filesystem change, networking, role creation or
activation is provided.

## Proposed capabilities, not installed role grants

| Component | Required fixed role classes | Secret boundary |
|---|---|---|
| kernel | ta_paper_testnet_kernel (existing control/execution operation union subject to future ACL proof); ta_paper_testnet_authority (scoped current worker binding); ta_paper_testnet_attestation (narrow retirement identity attestation) | TESTNET vault key and requested armed state only here; no OIDC, workspace, synthetic PAPER or legacy role |
| API | distinct ta_paper_api_identity, ta_backtest_api_identity, ta_paper_api_onboarding, ta_backtest_api_onboarding, ta_paper_api_linear, ta_backtest_api_linear, ta_backtest_api_replay, ta_paper_api_operator | explicit independent workspace vault key, canonical public origin/issuer, exact client ID and chosen client auth method; secret only for client_secret_basic; no TESTNET key/operator, no implicit fallback |
| PAPER/research | ta_paper_worker_identity, ta_paper_worker_linear | no workspace or TESTNET key; dedicated ta_paper_poll when market/intelligence scanner requested, dedicated ta_paper_spot_admission when onchain spot requested; no legacy operator fallback |

The helper's source enumerates the exact corresponding credential variable
names and boolean flag values. Five existing nonsecret read/producer flags
(TA_MARKET_PICKS, TA_INTELLIGENCE_PICKS, TA_ONCHAIN_SPOT_PICKS,
TA_SYNTHETIC_PICKS and TA_STRATEGY_SIMULATION) are required and must match
exactly on API and PAPER, preserving read/worker feature visibility. Only
PAPER receives the conditional poll and spot credentials; no additional API
execution capability derives from these flags. These API and PAPER role names are **proposed**
separate credentials/roles for future complete service operation and ACL
parity; the old operator name or role must not be reintroduced via an alias.
Dedicated poll/spot names match existing staged ports. Revision `b29-split-config.3` rejects the four former unused placeholder PAPER worker credentials (BACKTEST linear/replay, operator and forward), rather than generating or granting roles with no composed consumer. The active worker uses the dedicated PAPER identity/linear lanes and flag-conditional poll/spot; the stage still denies legacy demo-forward execution and unqualified licensed history configuration. No BACKTEST API role is removed. Older revision descriptors are rejected. Other AI/provider
credential and private remote database features are outside this narrow
profile and deliberately rejected until separately reviewed. Merely
validating a configured requested capability does not enable it.

The kernel DB union alone does not prove retirement authorization, and
neither the proposed authority nor attestation port is wired. Actual distinct
DB credentials, no inherited or effective excess privileges (including
PUBLIC/owner/transitive grants), current session/grants, private control ABI,
exact scoped role operation parity and maintenance writes must still be
qualified. This helper does not validate password correctness/entropy or
compare effective credential digests across arbitrary hosts. The owner must
verify actual DB role identities, scoped grants, unit environments and physical
UID/invocation separately. Preserve existing encrypted material; if
workspace currently falls back to TESTNET key, independently verify existing
workspace ciphertext scope/emptiness and approve key custody transition while
held, not merely set a new key. No raw secrets or credential hashes in
configuration evidence. Existing legacy path remains unchanged.

First adoption requires protected flat/held installation prerequisites,
exact sealed kernel closure/ABI/schema, current authority and physical sole
owner, explicit control/credential/stream/assistant parity and tested
rollback. Never run duplicate owners, authorize a kernel from config alone,
or use configured/armed fields as a health or protection result. The result
therefore labels runtime health, actual privileges and physical ownership
unverified. Working-order protection remains unresolved; no release guard
is loosened. No LIVE or real provider operations, host units, migrations,
grants, or role/password activation are in this change.
