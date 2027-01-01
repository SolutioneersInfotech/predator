# #105 Stage C1: compatible execution loop and capability extraction

C1 creates an explicit API control facade and worker execution facade with a runtime control-only GET guard at the final shared transport boundary, and extracts the existing startup reconciliation and serial one-second TESTNET tick loop. API configured armed status, current authorized lifecycle/retirement/credential handling and all current risk/durable order behavior are unchanged. API emergency-stop writes the existing authorized stop request; the worker still owns the actual existing cancel/submit path. Production worker constructs its execution facade and kernel loop only after the established supervised acquire; no new host/unit, provider calls, schema, API contract, owner promotion or deployment gate. Research/readiness waits for the same first completed TESTNET scan. Existing mixed-version GET-only maintenance and rehearsal compatibility export retains historical behavior; it is not a new owner. Both production API and worker use the explicit narrow factories, not that compatibility export.

**C1 is an in-process capability/composition restriction, not OS/database privilege isolation or release continuity.** API and worker still run under current shared user/key/operator credentials. Do not claim that hostile code with these shared privileges cannot dispatch. Synthetic child-process fixture demonstrates the extracted serial kernel object can retain its owner PID/loop while replacing unrelated mock component versions; no production process split, new strategy proposal interface, broker, or exposure is simulated by the process fixture. #105 stays open.

## Next C2/C3 design (not implemented)

Keep the whole existing TESTNET evaluation/reconciliation/protective kernel stable first, replace unrelated API/PAPER/research processes independently only under separately verified exact artifact/ABI/health and compatible schema. This avoids changing current TESTNET strategy decisions or adding market requests. Current B29 equivalent comparator hashes all non-API dependency code/contracts, not a kernel-specific closure; don't weaken it. A future pin requires verified dependency-closed stable kernel release/config/hash, immutable executable path, exact PID/invocation and root-owned supervisor. During first split adoption, current both-service layout, owner receipt, backups and protected approval remain; require approved flat installation for incompatible host, role, or schema. Existing API/research process restarts must not be allowed to implicitly promote owner or open admission. Measure memory and pressure on disposable representative 1GB system; no additional infrastructure or uninterrupted protection promise.

Actual privilege isolation needs distinct process identities, protected kernel-only credentials and narrow existing authorized control/read/quota operations. Do not merely set TA_TESTNET_ARMED=0 on API (current configured status and resume/start depend on it). Current API decrypts/reveals/enrolls/refreshes via shared key and operator role, workspace credential vault may fall back to TESTNET key, market/research quotas share operator DB access. Separate approved key custody/retail ciphertext compatibility, restricted roles and authenticated bounded private IPC with current server-derived session/tenant/member/grants/revision/generation; preserve CSRF/idempotency/retirement session and resume proof semantics. No public listener, bearer credentials/logs, arbitrary provider URL/executable, scope or owner commands. No new grants without review. Dedicated role/epoch tables would exceed current nullable ta-column online migration allowlist; separate approved migration number after concurrent work, no historical migration rewrite.

Owner transfer requires physical old process exit and canonical venue advisory lock, never TTL heartbeat alone. A future monotonic durable epoch and owner identity checked with journal admission plus old-binary refusal can strengthen fencing, but not substitute for physical process death or external order reconciliation. Lost ACK or crash after network send leaves existing immutable client ID for GET-only reconciliation; no blind replay of POST/DELETE. Any ambiguous ownership, pending/stale/unknown/unowned exposure, revoked authorization or incompatible schema/ABI holds as today. No forced flattening. If later pure TESTNET strategy proposal evaluation is separated, use existing kernel-acquired closed bars/immutable inputs, version/hash/revision/scope/expiry, bounded deterministic proposals and independent validation; no second broker read/write, no proposal-caused trade outside existing kernel risk/admission/journaling.

Existing working-order reconcile returns false and can block protective mark pass; all placement is market-only, no verified native conditional/OCO stop. Stable owner alone is not coverage for existing working orders. Keep deploy/entry guards unchanged; actual supported protective coverage and release continuity need separate verified work. Tests before C2 production: mixed-version stale capability, scope/grant/epoch, old-process hung/crash and physical handover, affected API/worker/key/role migration rollback, lost ACK/late fill/partial/unowned order, daily risk rollover, working/nonflat positions and unknown evidence, exact existing request/cursor/durable intent identity and no duplicate broker mutation, measured memory/CPU/protection gap, blocked receipt on ambiguous ownership and schema. No real broker tests or LIVE activation.

## C2a local protocol foundation

`src/runtime/testnetControlRpc.ts` defines the **unwired**, versioned read-only `testnet-control-read.1` codec and dispatcher. The exact allowlist is existing board, performance, lifecycle-list and resume-preview reads. There are no commands (including emergency-stop requests), broker setup/refresh/reveal/disconnect, retirement mutations, private provider calls, engine/maintenance/gate/owner actions or arbitrary URLs. No production caller, listener, deployment or public contract changes; this is not actual private IPC, process isolation or an authorization substitute for existing HTTP routes.

Frames must be exact UTF-8 JSON serialization with version, request UUID, bounded age (15 seconds; reject future timestamps), validated existing request shape, token and expected existing Seq session revision; reject unknown fields, duplicate/ambiguous JSON, oversized requests (16 KiB), incompatible version and mismatched replies. Reply DTOs use the existing pinned futures validators before encoding and again after decoding, capped at 1 MiB; resume-preview must identify the exact requested bot. At most four admitted reads run concurrently per dispatcher; additional reads fail busy, no unbounded internal queue. Expired work is not started after acquiring authority, late results discarded, and client must discard expired responses. This does not cancel already running database reads or guarantee a transport-level deadline; future transport must bound bytes before allocating, require private authenticated peers, prevent request/response mixup and impose a total deadline without retrying ambiguous future writes. No generic transport error or raw exception text is reflected.

The future trusted HTTP forwarding layer must preserve original verified request origin/fetch-site/CSRF context, not fabricate it. The dispatcher independently derives scope from the opaque token using existing `readPassive`, verifies revision, expiry, TESTNET grants and same-origin rules, and checks CSRF on resume-preview (and any supplied proof on ordinary GET reads). It invokes the existing local `withSession` authorization transaction, not an API-held transaction across a future IPC wait; existing authority rechecks membership, revision and grants under its lock. Resume identity retains the existing token SHA-256 and revision. No tenant/member IDs accepted from the request and no evidence of exchange ownership or protection is inferred. The isolated PostgreSQL integration additionally exercises real passive-token and local authority transaction scope, numeric-string revision, grant loss and revocation. The synthetic copied-byte transport and injected authority/service tests exercise the narrow codec, scope/fence, malformed/oversized/unmatched frames, stale/grant/revocation, limits and redaction; they do not prove peer identity, privilege separation, live owner continuity or actual protection. #105 remains open.

## C2b.0 offline privilege inventory and rehearsal (no migration)

The non-executable `docs/runtime/fixtures/b29-c2b-capabilities.json` inventories actual PostgreSQL effective TESTNET grants through migration 046, and a **worker-only** proposed narrower executor envelope. 027 removed broker DELETE; disconnect is an upsert/update, not DELETE. 029 allows SELECT on only `owner_resolution.bot_id`, not its sensitive evidence. Existing TESTNET role can additionally enroll/update bots and command receipts and invoke retirement; the proposed executor does **not** receive broker/bot INSERT, command receipts, retirement-admin reads or retirement mutation function. Event/fill/activity remain append-only; explicit sequence USAGE, exact functions, release gate SELECT/entry check, no gate update or owner disposition. This is neither a complete future control-side grant plan nor a readiness replacement. No RLS isolation claim for the service login; existing tenant/venue fencing and scoped queries still matter.

The separate proposed quota login has one poll-only wrapper calling the **unchanged** 028 admission function and shared budget; no direct priority selector, table reads/writes or reset. The authorization reader has one tenant/member-required wrapper around existing `runtime_bindings`, including revoked tombstones, no arbitrary global listing or session/onboarding access; this covers the current worker's scoped authorization read only, not future C2a session transaction or control parity. Neither login nor executor gets `ta` schema USAGE. Disposable evidence detects current raw PUBLIC EXECUTE ACL on three existing `ta` functions (intelligence_grant_guard, intelligence_step, linear_journal_boundary); no schema USAGE means the three runtime fixture roles cannot call them. Do not silently revoke shared PAPER ACLs to hide them. Wrapper owners are distinct non-login non-superuser roles with only underlying function execution and necessary schema USAGE, no membership or table access, CREATE revoked after fixture definition, explicit global default privilege denial of PUBLIC EXECUTE. Identity definer needs internal `ta` schema usage and its raw known PUBLIC function permissions, but cannot login or be assumed by callers; wrapper is static with fixed search_path. New actual schema/role design would need separate review of effective ACLs and defaults for each owning role, not wildcard grants or superuser SECURITY DEFINER wrappers.

Run offline source check with `node --import tsx --test tests/b29-c2b-capabilities.test.mjs`. The standalone **test fixture only** `node --import tsx tests/fixtures/b29-c2b-postgres.mjs /path/to/local/postgresql16/bin` initializes a fresh random temporary cluster, generated passwords, loopback-only ephemeral port and no inherited DB configuration, verifies its data directory, bootstraps exact repository migrations, creates only disposable named fixture roles/wrappers, then destroys the cluster. It accepts local binaries only, not endpoints or credentials. It compares the current legacy ACL, checks exact table/column/sequence/function privileges and role/owner/DB/schema/default ACLs, performs real restricted storage operations in synthetic DB (no exchange client), checks identity scope and revocation, shared quota counters/priority ceilings/cooldown, and rehearses legacy TESTNET revoke **only in that disposable cluster** while preserving the exact existing PAPER ACL and readable PAPER environment. It is not migration/provisioning tooling. No runtime composition, grant, migration, key, release or public contract is changed by C2b.0. No full worker/runtime compatibility, actual process separation or continuity is claimed.

**Remaining barriers:** deploy maintenance is GET-only at venue transport but needs database snapshot/reconcile and quota writes, so a SELECT-only reader cannot replace it. Existing root helper invokes the old shared-role/key maintenance path; a distinct reviewed proof path must preserve exact preflight/drain/receipt/rollback before revoking legacy rights. Current workspace vault may use TESTNET key fallback, with keyed per-record encryption and dedup/verified-account fingerprint; prove material independence before changing it. If shared, preserve existing workspace material and separately approve TESTNET-only credential resealing under unchanged scope/generation; old resume/retirement preview proof must be regenerated, durable receipts/journal unchanged. Do not decrypt unrelated retail records. Stable UID/private transport/peer verification, independently authorized complete control RPC (not C2a's read-only subset), scoped session transaction, root-pinned artifact dependency closure and config/readiness/notification/assistant parity, actual role migration and safe flat-only hold/recovery are future reviewed stages. Existing online migration restrictions, exact protected release checks, predecessor physical exit, durable intent reconciliation and no forced flattening remain. Working-order/protective exit coverage is still unresolved; no admission/owner or release gate relaxation. #105 remains open.

## C2b.0b column privileges and scoped fill prototype (disposable only)

The same self-created PG16 rehearsal now derives exact **column** UPDATE/INSERT privileges for existing worker storage from the offline manifest. SELECT and exact sequences/functions remain; no table-level INSERT or UPDATE. Actual storage tests exercise broker snapshot update, bot revision compare-and-swap, canonical scope lock and generation/current UTC risk-day admission, release gate denial, terminal local not-dispatched and margin rejection receipts, event/fill append and duplicate/conflict, daily-risk pending/clear/halt. They also deny immutable credential/identity/generation/config/strategy/intent terms and reservation/date mutations, historical timestamp/sequence injection, and control insertion or retirement/gate operations. The test directly records synthetic durable intent evidence; never invokes the worker, an exchange, order dispatch, or network transport. This is meaningful SQL compatibility evidence but not whole-service parity: production readiness currently demands table-level/control grants and would correctly fail with this profile. Even the narrowed columns still allow arbitrary mutable state/snapshot/risk changes and fabricated append evidence if the login is compromised. No RLS, row-level authorization, owner-epoch fencing or control parity is implied.

A separate **fixture-only** non-login narrow definer and fill caller exercise one database-side relationship fence. Following existing-store parity tests, the disposable executor loses direct fill INSERT; its old store call then fails. The new caller cannot directly read/write the journal, load credentials, assume the owner, or use quota/maintenance functions. Its static bounded function locks exact durable intent/bot/current broker rows (minimal updated_at UPDATE privilege permits the definer row locks), joins bot/tenant/member/product, requires durable canonical venue-order ID and retained intent generation/venue identity consistent with the current account, checks strict string raw receipt identifiers/side/aliases, and preserves the supplied JSONB facts unchanged. An opaque UUID is not rewritten; an exact repeat for the same raw ID/client/bot/equal JSONB is idempotent, conflicting same ID or compact/dashed/case UUID alias (including legacy uppercase) is rejected. A fixture advisory transaction lock serializes **only this prototype's** concurrent canonical fill identities; no proof about the production venue lock or competing legacy direct writers. Tests use independent connections and existing wrong-scope rows, malformed identity, wrong generation, conflicting facts, UUID alias races, legacy/missing identity and new late terminal evidence. Same-ID duplicate on a still-matching terminal intent is idempotent; new late evidence, discrepancy/submitting state, missing/rotated generation or absent venue-order binding is held, never treated as no fill/flat. Existing reconciliation may legitimately need such evidence (it can receive a fill before the order ID has been persisted); this prototype deliberately cannot replace that path. Do not wire it or drop the old role in production.

This narrow fence establishes relationship consistency only, **not** independent venue authentication, complete fill history/aggregate quantities, settlement/mark/risk proof, or continuous protection. Stored basis is trusted existing local evidence, not fresh venue proof; strict string/UUID receipt qualification may hold historical/alternate provider encodings. A future separately reviewed adapter/fenced write interface must preserve all existing reconciliation and protective exit behavior, durable intent/event atomicity, ambiguous/lost ACK, owner authorization/physical predecessor death, halt/retirement/maintenance semantics. In particular, DB-side scoped journal admission may not rely solely on a caller-supplied close flag to bypass release guards; scope and protection require independent proof. No code outside offline manifest/test/docs, no actual grants/migration/keys/IPC/runtime activation, and no release admission relaxation. #105 remains open.

## C2b.1a staged fixed-poll port (inert until separately approved)

Migration 047 is a **PAPER-only inert ABI** on paired manifests: it creates `ta_testnet.admit_poll(integer)` as SECURITY INVOKER with an exact fixed call to the unchanged 028 `admit_request('poll',cooldown)`, fixed search path, and revokes PUBLIC. It aborts if cluster-specific default ACLs grant execution to any non-owner. BACKTEST records the migration without a function. It creates no roles, login/password, grants to existing roles, key access, runtime changes or new automatic provider calls. It is not an online nullable-column migration and must not be added to the online allowlist; installation requires the existing protected, independently verified flat/held release procedure and exact approval. No manual stop/close or gate bypass to force that condition; defer while unsafe. Applying 047 alone is **not activation**.

The currently **unwired** `createDedicatedPollBudget` port in `src/testnet/pollBudget.ts` accepts only an explicit dedicated `TA_DELTA_POLL_PASSWORD` with loopback `B03_HOST`/bounded port, fixed `ta_paper_poll` login/database and fixed single-counter SQL. It never falls back to the PAPER operator, TESTNET/workspace key, connection URL or local budget, rejects known shared secret values, denies malformed/out-of-range cooldown, DB error or invalid result, and never retries a request; close is idempotent. Startup requires exact activated wrapper ABI (fixed source, SQL signature, SECURITY DEFINER, fixed search path, non-login `ta_paper_poll_definer` owner, exact caller EXECUTE only), no caller/owner membership, excessive roles/default ACL/object ownership, direct table/column/sequence privileges, alternate callable application functions, schema CREATE, unrelated schema usage or foreign DB access. This is startup attestation, not a continuous ACL monitor; future provisioning and privilege mutation must occur under protected owner coordination with old pools closed. Existing 028 migration/protected manifest remains the underlying budget authority. No raw DB exception or credential is reflected.

A future separately authorized **flat-held** activation must verify the exact migration/ABI and current roles, then provision a distinct NOLOGIN NOINHERIT non-superuser definer (no membership, no underlying table access, only ta_testnet USAGE and existing admit_request EXECUTE; owner-specific default PUBLIC EXECUTE revoked). Temporarily grant schema CREATE solely to transfer the inert wrapper to that owner, revoke CREATE, set SECURITY DEFINER, grant exact wrapper EXECUTE to a distinct least-privilege caller with only ta_paper CONNECT/ta_testnet USAGE. Caller password uses a new root-held generated SCRAM credential, never existing B10 or workspace/TESTNET material; no actual provisioning commands here. Confirm exact positive/negative ACL and adapter readiness while kept held. Review actual protected config and rollback separately; if any step fails, hold and repair/revoke just the new unopened capability, not existing operator grants or migration manifests, not old runtime with mismatched schema. No production role/password creation in this change.

Only after exact verification and owner approval wire marketScanner and intelligenceScheduler to the new typed port, preserving their existing lazy behavior, one shared quota window/cooldown, authorization, cadence and close semantics. Existing PAPER/demo still need B10 operator functions; execution and current maintenance still use the shared TESTNET store. Do not revoke B10 TESTNET ACL before full control/execution/maintenance parity; shared Unix user and shared secret env remain until a separate stable-process/key/role adoption. This narrow port removes a future unnecessary research capability, not exchange execution privilege isolation by itself. The same self-created disposable PG16 fixture exercises real 047 inert ACL/no roles and paired BACKTEST absence, rollback on unexpected default ACL, simulated activation only inside the fixture, actual dedicated adapter, same budget counters/32/36/44/48 limits and cooldown with legacy store, negative old role/direct priority/table/column/schema/foreign DB/membership/PUBLIC/default ACL and altered invoker mode. No production caller or role/grant is added, no live host/provider operation, and no release safeguard relaxation. #105 remains open.

## C2b scoped fill runtime parity (existing roles/schema)

The live reconciliation path now calls explicit `recordScopedFill` under the existing venue lock. Before any order lookup, reconciliation rejects an inconsistent bot/intent tenant, member, product or bot ID without writing a foreign journal event. Scope mismatch is distinct from ordinary unsettled reconciliation; running bot diagnostics pause/block without foreign identifiers. Emergency stop retains stop_pending on a scope mismatch (including typed fill mismatch after lookup or a mismatched reloaded working intent). Cancellation also requires a successful matching open/pending GET with positive unfilled quantity and complete fill reconciliation in the current call, with the exact verified venue-order ID matching the reload; ordinary unsettled/error or stale/changed order ID cannot reuse an old DB working state. Its existing cancel journal and state transition now require an atomic scoped working-intent/venue-order claim, no prior cancel attempt, exact row locks; denied or stale claim sends no DELETE. Authorization and quota order and final authorization check remain unchanged; no new provider operation. The PostgreSQL fill operation binds exact durable bot/intent identity and product via a locked join, derives client/bot keys for the append, preserves the existing 043 local-abort trigger and raw venue ID/JSONB semantics. A conflict uses a second fresh scoped statement to see a concurrently committed row; identical raw ID, client, bot and facts is idempotent, differing receipt is conflict, and changed/missing scope fails distinctly without the generic unscoped unknown-event write. The old unscoped storage method is retained only for historical test/compatibility fixtures; no production fallback. Existing migration 026 tables and privileges suffice; no new migration or grants for this step.

Valid lost-ACK, pre-observed and historical fills without durable venue order ID or riskBasis remain accepted under the existing verified lookup/page logic, including legacy opaque/raw numeric-derived IDs. Do not require the strict C2b.0b prototype's generation/UUID/terminal gates, normalize alias IDs, or move the fill append after the observed event: partial-write crash recovery must replay the same receipt before writing the observed event. Maintenance uses the same staged service/store from the target release, its existing GET-only venue transport and old-schema compatibility remain. No extra provider GET/write, no changed protection/admission gate or new role; the DB-bound relationship is not independent provider authenticity or full tenant authorization for a compromised shared login. The existing generic observed/unknown event path remains client-ID-only after successful reconciliation; normal application does not mutate identity columns and the venue lock serializes it, but arbitrary privileged out-of-band identity mutation is not fenced by this change. Future separately reviewed scoped event CAS/DB function and privilege adoption still require all execution/control/maintenance semantics. #105 remains open.

## B29 scoped generic event compare-and-swap (existing roles/schema)

Runtime reconciliation and submission now use a separate scoped event operation for ordinary unknown/discrepancy and observed acknowledgment/working/terminal receipts. It binds the exact durable intent and bot scope/product under row locks, compares prior state and null-safe prior venue order ID, and updates state/venue ID and appends the original facts in one atomic statement. Once a venue order ID is recorded, the scoped CAS cannot replace it; contradictory observed ID is diagnostic only (known canonical ID in facts, not durable binding). Submission ACK must match client/product/side/size/reduce-only and canonical order ID before persisting that binding; otherwise retain unknown and reconcile by client ID via the existing path. A successful scoped cancel claim passes its proven canceling state (not the pre-claim detached working snapshot) to immediate post-DELETE reconciliation. Terminal observed_filled/observed_canceled/observed_rejected/not_dispatched receipts cannot be reopened by a stale callback or unknown fallback after a lost commit acknowledgment. Scope mismatch and stale compare-and-swap are typed and do not trigger an unscoped event; scope mismatch on a failed observation's fallback propagates as generic local scope mismatch, never foreign identifier diagnostics. Valid same-state/same-order observations on separate ticks still append: this is state/order CAS, **not** a durable event-cursor or all-event idempotency guarantee. Existing 043 local abort, exact margin-rejection and scoped cancellation transitions are separate, unchanged. No additional venue requests, no new schema/roles/keys, no changes to entry or protective admission. Existing partial fill-before-observed ordering and historical lost-ACK/late receipt handling remain.

The same staged GET-only maintenance service/store can use these original 026 relations and existing role privileges; no migration/role activation or extra provider call. Existing historical fixture-facing unscoped event method is retained but no live reconciliation/submission path falls back to it. Scoped admission for beginIntent and future dedicated DB role/owner-epoch/IPC and maintenance/key separation are separate work; no claim of isolation from a compromised shared login or continuous protection. #105 remains open.

## B29 strict live intent admission (existing roles/schema)

The submission path now uses `beginExecutionIntent`, separate from the historical fixture method. It requires an active canonical verified venue session-lock context for the same tenant/member, not an arbitrary pooled connection or command transaction. Its existing admission transaction binds the locked running bot/product and connected broker's exact generation and venue identity, snapshotting the proposal before validation/await and checking exact intent product and existing market-order shape before persisting intent and submitting event. A single active admission per session and lock cleanup draining any detached admission prevent asynchronous unlock/release while SQL is in flight. An exited callback before the commit statement causes rollback; if COMMIT was already sent, possible durable receipt remains unresolved and never authorizes a POST. The shared gate (scheduled open or candle exit), UTC risk-day and matching risk basis, existing mayDispatch and stop/block checks are kept; verified independent mark-based closes retain their existing bypass of the scheduled gates only. Historical fixture admission remains unchanged and no live fallback uses it. Existing submission sequence and ambiguous-commit recovery are unchanged: a failed durable admission does not authorize POST and cannot blind retry; an already committed submitting receipt remains unresolved. No new requests, migrations, grants, credentials, durable execution epoch, or claim of independent role isolation or continuous protection. #105 remains open.

## C2a.1 staged complete read protocol and private transport (unwired)

This is the first coherent transport slice, **not** full C2 control parity or actual execution isolation. `testnet-control-read.2` is a distinct private ABI; v1 remains unchanged, with no negotiated downgrade or production fallback. Allowlisted controls correspond to current router and assistant-read authority:

| Operation | Existing route/consumer | Parameters/result |
|---|---|---|
| board | GET /testnet/bots | TestnetBotBoard |
| performance | GET /testnet/performance | explicit boolean accountPnlEvidence (HTTP opt-in v1 only), TestnetPerformance |
| broker | GET /testnet/broker | explicit boolean positionPnlEvidence (HTTP opt-in v1 only), TestnetBrokerStatus |
| sync-health | GET /testnet/sync-health | exact fresh/state/lastVerifiedAt/failures/retryAt |
| execution | GET /testnet/execution | exact armed boolean; no owner/gate command |
| lifecycle | GET /testnet/bots/lifecycle | exact active/archived/all filter, TestnetLifecycle |
| resume-preview | GET /testnet/bots/resume-preview | exact bot UUID, required CSRF and session-key proof, TestnetResumePreview same bot ID |
| watermark | assistant read | token-derived scoped committed hash; no tenant/member params |
| watch-watermark | staged private TESTNET invalidation | exact canonical PAPER anchor ID; same scoped lowercase-hex digest |
| bot-count | assistant read | token-derived scoped nonnegative safe count |
| account-proof | assistant read | token-derived scoped generation/stamp or null, no account/provider identity |

The original ten operations independently derive scope from opaque verified token, exact current Seq revision, account.read/bot.manage/audit.read, expiry, original origin/fetch-site and supplied CSRF; resume preview requires CSRF. Local `withSession` transaction rechecks current authority before the read. No API-held transaction across IPC. Existing strict DTO validators apply both ends, new internal DTOs are exact allowlists, and additive P&L evidence may not appear for an opted-out request. The kernel-side store port is intentionally narrow and injected; eventual production adapter must reproduce the existing read-only assistant proof in api.ts (verified scope/identity, connected state, snapshot time, riskVenueUserId match) and watermark/counter semantics. Frames must use exact JSON UTF-8 serialization; request/reply ID, operation, protocol, age, response shape match. No raw provider or DB exception reflected.

The additive, **unwired** `watch-watermark` read.2 operation accepts precisely `paperAccountId` as its target (never caller tenant/member, scope, permissions or claims). It additionally requires stream.read, along with the original three permissions and exact session revision/expiry/origin/fetch-site/supplied-CSRF checks. A trusted local port must resolve the single canonical ready PAPER binding for the token-derived tenant/member using the existing identity binding merge, not any merely visible account grant; absent port, conflicting/revoked binding or noncanonical account fails closed. Before reading, verify canonical equality and actual account authorization, then pass that exact PAPER account to local `withSession` for its account-grant check. After the local transaction completes, recheck passive current membership, revision, original permissions, canonical binding and actual account grant before emitting even the digest; enforce the original expiry/deadline. Do not acquire a nested authority-pool connection inside `withSession` (its four concurrent reads can exhaust the shared pool). Existing read operations are unchanged. No new socket, role, public contract, production WebSocket producer or caller, runtime wiring, provider call, key access or database migration. The digest retains the existing store watermark semantics; it is not a proven complete commit sequence, trade or maintenance authorization, and this capability does not repair underlying watermark late-commit behavior.

Private transport uses a fixed Unix socket path per trusted composition, an exact non-symlink 0700 private directory/0600 socket owned by configured effective UID (must equal process euid), all ancestors owned by root/current UID and not writable by other users except root-owned sticky /tmp with a directly owned 0700 fixture child; verify socket type, owner and ancestry before chmod and same device/inode afterwards, never manually unlink an uncertain path; same-UID/root mutation is outside this fixture trust boundary, TLS 1.3 mutual peer CA validation **and** exact independent leaf fingerprint pins before sending or dispatching application bytes, no ambient trust store or TCP/fallback. Synthetic same-UID fixture uses newly generated ephemeral certificates in a disposable directory; no credential provisioning, actual cross-UID group/peer ACL or OS privilege-isolation claim. Future production composition must separately approve root-owned durable endpoint/UID/permissions and certificate custody, rotation and peer attestation; the same-UID private fixture is not that deployment. Length-prefixed single requests/replies validate size before allocation (16 KiB/1 MiB), cap eight transport connections and four in-flight reads, bound handshake and total lifetime, close on malformed/oversize/timeout/unmatched response, no retry. Late reads may finish locally after transport close; no claim of DB cancellation. No production listener, changes to roles or keys, or automatic calls.

Actual route parity still needed: POST /testnet/bots create/start/resume/pause/stop/emergency request (existing schema/Idempotency-Key, same-session resume proof); retirement archive/delete/discover/preview/confirm (existing request/receipt and prepare outside authority transaction, local fence during commit); broker enroll/refresh/disconnect (existing secure scope/GET semantics, no automatic replay of non-idempotent actions); reveal-key (secure HTTPS Origin/CSRF/local authority, exact existing key identifier only, never signing secret). No corresponding opcode exists here: later independently reviewed protocols must preserve request/reply contract, method-specific authorization and existing durable idempotency where present, report ambiguous response rather than retry or fall back, avoid secret/raw payload/log/diagnostic disclosure, and never expose generic engine/tick/dispatch/order/cancel/maintenance/gate/owner/provider APIs. Keep credential-bearing operations in a separately reviewed boundary.

Assistant currently calls scope-only ports under outer authority transaction; future integration must pass original verified token/revision without holding API transaction across IPC, retain before/after watermark and proof freshness. Stream `testnet.changed` additionally requires stream.read + account.read + bot.manage/audit.read, same verified current PAPER account binding, token/revision and per-poll authorization. Current DeliverySource passes scope only; **no watch opcode or integration** in this slice, no scope-only trust: later reviewed token-bound stream adapter must independently revalidate all these conditions. User HTTP/stream contracts remain untouched. API health configured/armed remains current behavior because no wiring changes.

Tests: pure codec/synthetic service, bounded incremental frame decoder, real disposable PostgreSQL authority scope/revocation; mandatory Linux integration fixture starts an isolated mocked kernel UDS server plus separate API client process, replaces API while retaining kernel PID, and tests peer pins, scope and ABI denial, oversized frame and timeout. Existing CI already invokes integration/*.test.mjs on Linux; no workflow edit or skip. Local executor denies even minimal AF_UNIX bind (EPERM); actual transport acceptance is **not verified locally** and must pass hosted Linux and independent review before approval. No alternative transport or permission workaround. #105 remains open; stable owner/UID/key/DB roles, complete mutation parity and working-order protective coverage remain separate.

## C2a.2 staged DB-only lifecycle command protocol (unwired)

`testnet-control-command.1` is a distinct private ABI, with a separately named fixed `command.sock` endpoint using the reviewed C2a.1 private UDS TLS peer/path/framing/deadline controls. Read endpoints refuse that command socket name; command endpoints cannot select an alternate read socket, and the private shared frame helper is not an exported generic mutation call. Each listener validates its fixed protocol marker in exact UTF-8 JSON before invoking any dispatcher, even if a structurally similar dispatcher were accidentally mispaired. No downgrade, automatic resend or fallback. Two in-flight commands (e.g. no unbounded admission queue), existing eight connection/16 KiB request/1 MiB response caps and exact request age. Same UID fixture only, not OS role/key isolation.

Exactly one allowlisted opcode `bot-lifecycle` accepts existing schema-valid `TestnetBotCommand` for **pause, stop, resume, emergency_stop request only**. Existing HTTP origin (HTTPS exact configured origin), fetch-site, CSRF, current opaque token, Seq revision and account.read/bot.manage/audit.read independently checked; no scope or resume-identity from caller. Kernel-local `withSession` rechecks current authorization and age before invoking the DB-only service method, holding the authority transaction locally, not across API IPC. Resume uses SHA-256(token) and current session revision, the existing proof/eligibility/revision logic, never a fabricated proof. The idempotency key is the original validated UUID, not transport request ID; existing `withCommand` scopes receipt by tenant/member/key, exact canonical request fingerprint (resume also includes identity), writes mutation and receipt in one transaction. No store/command/admission/retirement implementation changes.

Emergency stop preserves current contract: explicit action with target ID requests scoped bot stop; absent ID explicitly requests account-wide scoped stop. Optional revision remains existing service semantics (not a new revision check). It persists stop_pending for existing worker handling; **the protocol itself cannot cancel, place, flatten, tick, or invoke provider transport**. No production use or explicit owner operation in this slice. Current service pause/stop/resume logic and risk gates are untouched.

Replies must validate existing TestnetBotReply and exact targeted bot UUID identity (schema-validated, case-insensitive identity comparison, original request/fingerprint spelling untouched) or null bot only for account-wide emergency, same operation/protocol/request ID. Only finite safe outcome codes cross IPC; no raw exception/provider text. Before admission, malformed/unauthorized/expired/busy requests cannot mutate; known typed transactional rejection/conflict stays explicit. After method admission, unknown exception, malformed/late reply or loss after bytes sent means `outcome_unknown`; no assertion of rollback, no automatic resend or new key. Existing receipt may be replayed explicitly by current authorized caller using the **same** key/command/identity, not blindly replaying an order or regenerating proof; a historical receipt is not a fresh board. If outcome is uncertain, future API integration must guide caller to verify current state and preserve idempotency key; known safe copy and status mapping need independent review. No public error schema change today.

Deferred: create/start currently perform synchronize GET preparation; review exact preparation/authority/commit sequencing before command transport exposure. Retirement archive/delete/discover/preview/confirm performs authorized GET-only preparation outside provided commit fence; importantly, existing `withCommand(...,fence)` fast committed-receipt replay returns before fence. Separate fix and real revoked-session replay regression are required before introducing any retirement opcode; re-read exact scoped committed receipt under current local fence, no unprepared mutation or extra GET. Preserve retirement evidence/revision/generation/HMAC expiry/explicit confirmation/admin proof and exact operation-specific request/reply schemas. Existing retirement route remains untouched here. Broker enrollment/reveal and non-idempotent refresh/disconnect require separately reviewed credential boundary and non-retryable semantics; no credential-bearing opcode. Assistant/watch token integration, stable process pin, separate role/key custody, actual kernel rollout/rollback and attributed working-order protective coverage remain unresolved, no release admission relaxation.

Local synthetic tests cover typed allowlist, exact scope, required CSRF/origin, resume identity, outcome ambiguity/deadline/backpressure, receipt replay, and existing read framing/path tests. Disposable PG fixture exercises actual control service with sealed synthetic flat snapshot and transport-that-fails-on-any-call: same-key concurrency, scoped key reuse and wrong target, real token grant/revocation, resume same-session proof and different-session conflict, lost outer commit response and same-key replay, scoped account-wide stop request, **zero provider calls**. Mandatory Linux socket fixture with ephemeral synthetic peers tests API replacement while retaining mock kernel PID and exact receipt, lost command reply, wrong peer/ABI/capability, no automatic resend. Local AF_UNIX is unavailable (EPERM; previously independently confirmed); actual two-process fixture must run and pass existing hosted PostgreSQL integration glob in both matrices without skip. No alternate transport or policy bypass. #105 remains open.

Targeted retired/archive/delete IDs remain not-found because the existing retirement trigger suppresses the update; no successful null targeted reply is permitted. The existing read resume-preview UUID reply comparison has separate case-spelling parity follow-up; no read ABI change in this command slice.

## Retirement replay authorization prerequisite (existing HTTP path)

The existing retirement `withCommand(..., prepare, fence)` fast receipt optimization now re-enters the same local authority fence for **both** a completed historical receipt and an existing conflicting fingerprint, then rereads the exact tenant/member/key, original fingerprint and exact database JSONB response (raw database text for equality, not a JS numeric round trip). Missing/changed/incomplete or mismatching observed receipt fails closed with existing command conflict; that branch never invokes unprepared mutation or a new venue GET. A valid authorized historical receipt (including an expired preview) remains unchanged, not regenerated, and scope/current authorization are independently rechecked before returning it. Existing fresh preparation stays outside the authority transaction and final commit inside it; matching incomplete receipt still follows prepared path, no-fence behavior unchanged. No retirement command transport opcode, contract/migration/grant change, or additional provider operation. Disposable PG fixture uses actual retirement.apply and session authority, synthetic historical receipts, revocation/grant loss at fence, mutation/deletion race, scoped key reuse, fresh prepare ordering and zero provider calls. #105 remains open.

## C2a.3 staged retirement transport (unwired)

Distinct `testnet-control-retirement.1` ABI on fixed `retirement.sock` only, with same reviewed euid/ancestry/peer CA and fingerprint mTLS controls, exact wire marker before dispatch, no read/command socket crossover. Fixed 15-second ingress admission age, 60-second absolute operation lifetime (existing identity verification two sequential up-to-8s GET, snapshot GET deadline12s, optional history/order GET deadline12s plus DB overhead), four transport connections and one admitted retirement with no queue or auto-resend. Prior read/DB-only command lifetime/caps unchanged. No caller-selected duration or generic command/venue/credential capability.

Exact allowlist and existing request/reply contracts:

| Action | Request | Reply |
|---|---|---|
| archive | TestnetArchiveRequest | TestnetRetirementReceipt, archive |
| delete | TestnetDeleteRequest | TestnetRetirementReceipt, delete |
| discover | TestnetDiscoveryRequest | TestnetDiscovery, no partial preview |
| preview | TestnetPreviewRequest | TestnetReconciliationPreview, manual_close only if orderId supplied, otherwise quarantine |
| confirm | TestnetConfirmRequest | TestnetRetirementReceipt, exact requested disposition/confirmation |

Both ends validate exact schema and canonical UUID reply identity (not original request spelling, fingerprint, or key). Discovery emits complete manual-close proof only for a unique nontruncated candidate, otherwise no proof fields; cached preview expiry is historical and never regenerated. Original idempotency key passed unchanged. No scope, credential, authority, provider address, direct order action, bot create/start, generic owner/gate/maintenance, or arbitrary method accepted.

Token-derived scope and current Seq, exact HTTPS Origin, fetch-site, CSRF and three TESTNET grants rechecked in a brief local session preflight; **release** that transaction before invoking existing authorized GET-only preparation. Existing identity, canonical venue lock, shared priority/quota, snapshot persistence, generation, flat/no outstanding orders, full ordered history/attribution, exact facts/hash, explicit HMAC/expiry/confirm, independent retirement attestation and admin/quarantine checks remain in existing service/store; no provider write or added GET. After preparation (or initial historical receipt lookup), supplied final fence independently rechecks current session and absolute deadline before running exact #128 replay/commit under local session authority. No API session transaction across IPC. Before final fence, timeout/revocation/known disconnect fails closed on the retirement decision; prior authorized snapshot/quota work may already persist/finish. Private socket close/end/error is observed as disconnect signal; no cancellation of SQL once final work starts, and late/lost response after bytes sent or unknown post-fence outcome stays ambiguous, never blind resend or use a fresh key. Explicit current authorized same-key replay alone returns immutable historical receipt without new GET. Finite known reason codes only, no raw exception/signing/preview token diagnostic disclosure. No public contract change.

Disposable PG test exercises existing actual control service with synthetic mock GET-only transport, all five actions, scope/generation/flatness/history/proof/admin denial, actual session preflight and post-preparation reauth, historical expired preview replay, revoke before final fence (no decision/receipt), lost commit result then same-key replay without GET, and existing #128 fenced replay. Synthetic pure tests cover typed ABI/result constraints, 15/60 budget, no queue, pre/post-fence disconnect, peer protocol mispair and ambiguity. Mandatory hosted Linux fixture starts separate mocked retirement kernel and API child, all five opcodes, prior ABI rejection, peer pin, API termination during prepare (no decision) and after commit (one immutable receipt recovered after replacement, kernel PID retained). Local AF_UNIX bind denied EPERM; actual socket acceptance remains mandatory in existing integration glob, including both prior UDS fixtures, no skip or policy bypass. No production listener/keys/roles/credentials/wiring, no release gate or protection guarantee. Credential/refresh and create/start controls, assistant/watch parity, stable independent owner roles/key/pinned supervisor and working-order protection remain separate. #105 stays open.

### Staged credential-blind refresh endpoint

`testnet-control-refresh.1` on fixed private `refresh.sock` permits only existing broker refresh (`Empty`, explicit boolean `positionPnlEvidence` query opt-in). It carries no API credential or signing secret; strict public `TestnetBrokerStatus` excludes private fields and omits additive position evidence on opt-out. The private dispatcher derives scope from current token/revision, requires exact HTTPS origin, CSRF and all three TESTNET grants, checks current authority briefly, releases that transaction before existing GET-only refresh, and rechecks current session before disclosure. Existing venue-lock and snapshot/quota sequencing is unchanged. An already-authorized refresh can persist snapshot/quota effects after revocation/disconnect, so post-admission failure is `outcome_unknown`, not a rollback assertion. Inspect current state using the separately authorized broker status read and `lastVerifiedAt`; no automatic retry or fallback, and an explicit refresh is not durable receipt replay. Fixed 15-second ingress, 30-second lifetime, one dispatch without queue, same pinned mTLS local ABI. Unwired same-UID fixture only, no production listener, role, credential or gate change. Mandatory Linux actual process socket test uses the existing integration suite; local AF_UNIX restriction is not bypassed.

Reveal remains excluded pending separate custody review; enrollment needs approved sensitive ingress/key-boundary and post-prepare authority/generation fencing. Disconnect currently changes credential generation and bot state without independent flat/protection proof. Create/start likewise need independent GET preparation and authority-fence review. These staged ABIs do not establish a stable production owner or working-exposure protection continuity.

### Current create/start authorization correction and full split adoption boundary

The existing keyed `/testnet/bots` `create` and `start` commands now use brief current-session preflight, existing GET-only snapshot preparation without the auth transaction, then a fresh current-session fence for the historical same-key receipt/conflict or the exact scoped local command transaction. The existing canonical venue lock, account generation and qualified snapshot check, stopped creation, first-time flat Start proof, bot revision, release gate, activity and durable receipt semantics remain. Valid prior receipts do not refresh the provider or mutate again; lost response recovery is an explicit same-key replay, not an automatic retry. Authorization can expire after preparation; already authorized snapshot/quota writes are not claimed rolled back, but the bot/receipt cannot commit through a failed final fence. Resume retains its existing session-identity-bound proof and no-GET flow. No new production transport, broker writes, role or schema changes in this correction.

The next coherent split integration is a disabled-by-default mode, not automatic deployment admission: pinned kernel process owns existing control/execute services and unchanged execution loop; replaceable API uses token-bound clients for all TESTNET routes with no old local-key/store fallback; PAPER/research worker uses the existing separately provisioned poll-only quota port and never constructs TESTNET execution. Preserve original HTTP status/contracts and actual current permission checks. Credential routes require independent approval for sensitive ingress to the kernel (not signing secret over general RPC), enrollment post-GET current authority/generation fence, identifier-only no-store reveal, and disconnect must not drop credentials/protection of a nonflat, working or unresolved account. Current disconnect lacks that independent proof. Copilot's before/after watermark and observed-at coherence and stream's PAPER-account anchor, current stream.read/account.read/bot.manage/audit.read and session revision checks must survive token-derived transport; caller-supplied scope alone is insufficient. Re-read current authority before disclosure; avoid holding API authority locks over provider prep or IPC. Maintenance/doctor must preserve existing verified identity, GET-only provider and durable snapshot/quota responsibilities without exposing a general operator port.

Separate OS/DB custody remains to be built and explicitly authorized: root-owned pinned kernel release/dependency/config closure, distinct service UIDs and reviewed cross-UID socket ACL/path/mTLS trust (current staged sockets intentionally same UID), narrowed effective DB operation grants with current PAPER compatibility and shared quota parity, and independently verified TESTNET key separation. The existing workspace vault fallback to TESTNET key prohibits simply dropping that key from API config. First adoption must be flat-only, gate held, complete fresh scoped all-account proof, no working/pending/unowned exposure, physical predecessor exit before new single owner acquires, exact schema/ABI/current auth health; rollback also requires verified physical exit and flat proof. Ordinary later compatible API/PAPER releases must demonstrably retain kernel PID, invocation/cgroup/UID, immutable closure and unchanged supported ABI/schema; kernel updates cannot be allowed merely because another process remains alive.

Working-order safety is still unproven: current evaluateAndExecuteBot first reconciles unresolved intents and returns early before mark-driven protection on any unresolved result; current venue order path is market-only and no verified native stop/OCO protection exists. Stage A/B attribution proves ownership only, not continuous protection. Before relaxing deployment guard, independently qualify complete raw orders/fills/current and potential inventory, preserve exact reduce-only protective eligibility and no duplicate/unowned dispatch, prove partial/late fill, cancellation ambiguity, lost ACK, timeout, quota/DB/CPU starvation, lease loss and supervisor recovery behavior, and enforce either verified venue-native protection or independently tested owner continuity. Never infer safety from flatness alone or silently stop active bots; unresolved/unowned evidence remains fail closed. No production guard relaxation or kernel adoption is part of current patch.

## C2c.0 full-bundle closure evidence (offline, not activation)

`deploy/gcp/kernel-closure.mjs` measures a complete, synthetic/extracted release payload at its exact SHA-named physical path before receiver installation markers. It is deliberately **not** a smaller dependency classifier: every file and directory of the current release archive roots (including API, deploy helpers, package metadata, contracts, schema, source, compiled code and actual Node dependency bytes) contributes to a versioned, deterministic SHA-256 digest. This conservative first closure has no ignored API/research paths; it cannot declare a changed worker compatible. It requires the exact RELEASE marker, expected owner, regular single-link files and real directories, no symlinks or group/other writable or special permission bits, and bounded depth/entries/bytes. It compares opened-file identity and metadata before/after reading, rechecks directory entries/metadata, rejects extra top-level entries, and emits aggregate evidence only. A failed comparison is not an admission or release result.

Tests create and compare disposable synthetic bundles, mutate dependencies, source, schema, contract, host, API bytes and modes, and verify unsafe topology, identity, extra/missing entries and malformed evidence fail closed. Tests use no provider, trading account, database, credentials, real release directory or installed helper. The module has no command-line entry point, no runtime caller, no service/environment or workflow changes, and no authority to install, elect, promote, restart or trade. Existing receiver, activator and B29 compatibility gate remain byte-identical.

This measurement alone is **not** immutable runtime custody or dependency closure proof. A future isolated root-controlled installation must seal the physical artifact and ancestors against writers throughout verification/use, retain/pin it independently of `current`, verify the exact runtime Node executable/native loader/system libraries and effective allowed configuration (never print/hash raw secrets in public evidence), bind exact ABI and DB schema/admission/roles, and independently verify current process PID/invocation/cgroup/UID/physical predecessor exit and measured health. Root races, writable ancestors, external module paths, mutable environment and post-measure modification cannot be ruled out by this offline digest. No raw environment/credential data is read. A future protected verifier must bind an independently trusted digest; measuring an untrusted tree and trusting its own digest proves nothing. No new release admission or compatibility exception is enabled.

The protected first split still requires complete credentials/create/start/stream/assistant ABI parity, separate OS/DB/key custody, fixed poll-role adoption, flat-held maintenance, and verified protection and resource behavior. Once a separately reviewed kernel executable and authority boundary exist, keep its *entire* sealed original bundle/version pinned while independently replacing API/PAPER/research under verified ABI/schema compatibility. Do not derive reduced dependency closure from import scanning or ignore mutable paths. #105 remains open.

## Staged standalone TESTNET execution composition (no activation)

`src/runtime/stableTestnetKernel.ts` composes the existing restricted TESTNET operator store, database identity directory, existing execution service, and C1 serial startup/tick loop independently of PAPER, research, notification, API, or strategy-dispatch construction. It validates the already provisioned TESTNET storage and primary identity directory before constructing the execution service; it does not provision roles, migrate, activate the dedicated poll-only port, accept an administrator password, or fall back to a legacy environment binding. The staged factory requires an explicit transport adapter, keeps the existing service's shared PostgreSQL priority budget, and can receive the existing private hint listener. No new venue request, strategy, order/admission rule, provider address, IPC method, credential path, service or executable entrypoint is introduced. Production `worker.ts` retains its existing construction, supervisor acquire, scan gating, and resource lifecycle; the only change there is reuse of the extracted exact current scoped primary-binding authorization helper. Profile/guest overlays are not execution grants.

The factory is single-start/single-close and accepts cancellation of an **already externally acquired physical owner** plus shutdown. These signals are cooperative cancellation only, never a lease, durable epoch, supervisor or ownership proof. Owner loss is not a member revocation: an unavailable-owner error fails closed rather than fabricating a false member authorization and pausing a bot on that basis. The existing directory grant is read current on each check; loss before/after the directory read prevents new admission. Losing ownership blocks newly admitted adapter calls and new private listeners, stops scheduling, waits for existing admitted work and the existing startup/serial tick loop, then closes service/hints, store, and directory. A sent request must settle through the existing timeouts/journal/reconciliation; neither its response nor any prior authorized local snapshot/quota effects are claimed rolled back. No implicit restart, replacement or second owner.

The opt-in **test-only dependency seam** permits a real restricted store with enumeration narrowed to the fixture's generated scope because hosted integration suites share a disposable database. Readiness, grants, actual PG transactions/locks, journal operations and shared quota remain real. The subprocess fixture uses a synthetic GET-only venue and separate representative v1/v2 read-only component processes with only the existing PAPER identity role (not the TESTNET key/operator password); they exercise different fixture read-policy paths, not two deployed API release binaries. Tests verify current directory grant removal, stable owner PID and serial cadence, one durable pending cancellation observation with no duplicate intent/venue write, failed startup with wrong identity/operator credentials or an already lost owner, no auto-restart, owner loss during an already admitted mocked GET, no following adapter admission and bounded cleanup. This is meaningful local current-engine/database process lifecycle evidence, not actual broker protection or OS custody.

**Not production acceptance.** No root-pinned physical supervisor, separate service UID/cgroup, private control ingress, durable ownership epoch, complete credential or key-separation/rotation proof, real release-compatible component binary swap, working-order/partial-exposure protection or online safe adoption is established by this staged factory. It must not run beside the production worker, infer custody from same-process flags/signals, or be activated to relax existing release safeguards. Real split composition/rollback and unchanged protective ownership require the separate reviewed plan above. #105 remains open.
### Staged mark-protection coverage diagnostic (not runtime activation)

The current running TESTNET worker reconciles existing unresolved intents
before evaluating stop-loss and take-profit marks. An unsettled lookup returns
before that mark path; separate recovery traversal can also defer the bot for
the current tick, and startup reconciliation can pause it. The two paths must
not be confused: a known partially filled entry may already have exposure even
while a remaining order can increase that exposure. An uncertain POST outcome
must not be interpreted as no order and must not cause a second protective
submission. The database's canonical execution context serializes an admitted
intent insert, not an independent universal single-nonterminal-intent invariant.

`collectProtectionCoverage` is **staged, read-only, not called by the running
worker/API/release gate**. It reuses the existing committed signed-GET order
collector, account snapshot freshness and receipt digest, exact scoped
journal, complete fill history from flat genesis and existing directional
mark function. It does not make a refresh, venue request, read credentials,
reserve an intent, perform an action, or affect trading. Separate canonical
lock acquisitions avoid nested collector locks; exact persisted account,
bot, journal, index and watermark checks refuse a changed cut, including
late receipts. The capture's original 15-second evidence interval is
rechecked at the final cut. Scope and authorization are rechecked; histories
over the existing 100-order or complete-fill bounds, explicit identity
contradiction, duplicate UUID aliases, hidden/disposed same-instrument peers,
unowned working orders, lost ACK, missing receipts or stale evidence cannot
produce a positive coverage conclusion.

A demonstrated narrow case is a single flat-genesis entry with one exact
attributed partial fill and a verified working remainder. Matching net
inventory and a breached mark allow the diagnostic to say that
`reconciliation_blocks_mark_path`; the remaining entry lots are separately
reported, not added to the current position or assumed filled. A terminal
history additionally needs existing exact daily-loss replay, including cost
basis; a paused bot cannot be called protected merely because the order
settled. More complicated partial close/reopen and mixed historical
nonterminal cases are explicitly unverified pending a qualified replay.
All result kinds are diagnostic only, and every observed result carries
`coverage: "not_proven"`. Even `mark_path_candidate` is not dispatch
authorization, guaranteed execution, continuous protection, or a pass of
the B29 release gate.

The disposable PostgreSQL fixture uses the real current reconciliation and
snapshot persistence with mock GET-only venue transport, a lost-ACK intent,
partial entry and late fill, an unowned competing order, stale capture and
same-instrument peer. It observes the prior mark-path gap, refuses incomplete
ownership, and checks that collecting this diagnostic itself does not mutate
the journal or issue any request. No real account or order is involved.

Closing the remaining gap is a distinct policy decision, not an evidence
classifier change. Options need separate review and representative tests:

- Keep observing and reconcile the outstanding entry; no second send is
  allowed, but a breached mark remains unprotected until settlement.
- An explicitly authorized order-management policy could first prove and
  cancel the outstanding entry remainder, then re-read exact fills and
  current position before any protective reduce-only exit. Cancellation/ACK
  loss, late fills between observations, repeated recovery, stale data,
  emergency priority quota, and only-one-owner semantics require a durable
  protocol; a cancel response alone is never proof of flatness.
- Venue-native conditional protection could be considered only with verified
  provider support, authenticated ownership, trigger and reduce-only semantics,
  exact size adjustment/fill reconciliation and loss/restart tests. Its
  availability is not established in this fixture.

Neither protective cancellation, flattening, parallel submission nor native
conditional orders are implemented/enabled here. No deployment safeguard is
relaxed; continuous protection for partially filled or unresolved orders
remains unproven.

### Staged broker enrollment and rotation capability

`testnet-control-enroll.1` is an independent, opt-in private protocol on fixed
`enroll.sock`; it is not a general command/read forwarder. It defaults disabled
and is not wired to either production process. It carries only the existing
`TestnetEnrollRequest` through locally pinned mutual TLS, with scope derived
from the current session, origin/CSRF, revision, and required account/bot/audit
grants. The existing authorized HTTPS API necessarily receives plaintext
credentials in request memory before forwarding; this boundary does **not**
isolate in-flight enrollment from a hostile API process. JS strings and runtime
copies cannot be guaranteed zeroized. Never log, cache or persist the frame,
request or credential outside the existing encrypted kernel broker record.

The dispatcher releases the preflight identity transaction before GET-only
preparation. Existing enrollment code owns the final canonical venue lock,
current identity fence, generation CAS, watermark, deployment admission, and
15-second preparation evidence bound; the capability rechecks expiry, signal
and flag at the final fence and requires current authorization again before
disclosure. Neither the raw key nor signing secret is returned; the existing
masked status is schema-checked and full credential echoes rejected. There is
no receipt, implicit retry or cached response. A failure once preparation
begins or transport loss after sending is outcome unknown, not evidence the
mutation rolled back; verify current authorized status before any deliberate
new enrollment. The mock GET and native AF_UNIX/mTLS fixtures use synthetic
credentials only. No provider calls, database migrations or runtime wiring
are introduced by this stage.

### Staged broker disconnect capability

The dedicated fixed `disconnect.sock` uses the independent
`testnet-control-disconnect.1` protocol, disabled by default and not wired
in production. Only the existing empty request is accepted; no caller scope,
force, stale snapshot, or alternative operation is admitted. The token-derived
member/tenant, exact session revision, required account/bot/audit grants,
origin and CSRF are checked before preparation, at the existing service's final
authority fence, and before disclosing a successful result.

The sole implementation is the existing safe `service.disconnect` from #148.
It performs the fresh owner-bound GET-only flat-account verification, complete
journal reconciliation, canonical generation/cut and transactional deletion
checks. The private ABI does not duplicate that logic, expose credentials or
return a cached snapshot: success is only the existing canonical empty
disconnected status. Any failure after preparation starts or a lost response
is outcome unknown, never a claim that no deletion occurred. There is no
automatic retry or command receipt. An explicit subsequent authorized request
may observe already disconnected without any additional mutation or GET.
No provider access, runtime wire-up or migration is introduced here.

Enrollment additionally retains at most 256 opaque digests of admitted request
IDs for the 30-second hard bound in the kernel process. It rejects repeated
IDs as outcome unknown and fails closed when full or the admission clock
regresses. This is not a result cache, credential store or durable exactly-once
guarantee across process restart. A deliberate new request still requires current
authorization and new ID; do not retry an unknown enrollment automatically.

### Staged API request adapter

`testnetControlApi.ts` is a disabled-by-default, unwired API-side client
factory. It checks current server-authenticated session/token, exact HTTPS
origin and CSRF for POST-shaped operations, existing permissions, and
session revision/expiry, both before one fixed IPC call and before any reply
disclosure. Read GETs retain nullable Origin/CSRF, except resume preview
requires CSRF; watch additionally requires stream.read and its existing
kernel canonical PAPER-anchor fence. No API identity transaction is held
over the IPC call. Client transport pins the eight separate socket names
and uses the existing codecs/DTOs. No generic caller-provided scope, local
service/key/store fallback, provider connection, receipt reconstruction or
automatic retry is admitted.

Future HTTP integration must supply only the trusted token/session from
existing auth middleware and exact request headers (normalize absent header
to null), keep existing HTTP method, body/query and schema validation,
Cache-Control and reveal no-ETag behavior, and map `PrivateTestnetApiError`
fields without treating unknown outcomes as retryable. It must not wrap
adapter calls in the old local `withSession` transaction. It must retain
protected same-session structural query validation and all existing
HTTP response shape/authorization behavior. This stage deliberately does
not register new routes or replace existing production router/service
dependencies. Mock round-trip codec tests cover all current TESTNET HTTP
operations, internal read ports, distinct command/admission dispatch,
explicit idempotency keys and pre/post current authority. Existing isolated
real PostgreSQL and native hosted UDS gates remain mandatory.

The staged protocol's coarse `command_rejected` and `retirement_rejected`
cannot distinguish every legacy 409/422 detail; the adapter maps them to
an explicit generic conflict, not a fabricated exact legacy reason.
Maintaining exact original HTTP status/details for those cases requires a
reviewed additive protocol/error-code design before production route
substitution. Unknown mutation outcomes are separate, nonretryable 503s.

The API read adapter captures only each operation's exact own-key primitive DTO
synchronously, before passive authority awaits. Reserved envelope fields,
accessors, symbols, inherited fields and invalid IDs/flags are rejected.
The frozen operation copy is used both to choose CSRF/stream proof requirements
and construct the request; the trusted token/revision/headers are applied
last. Caller mutation while an identity lookup is pending cannot switch the
authorized operation or scope.

### Staged HTTP parity and safe known failure details

`testnetControlHttp.ts` is a standalone, disabled-by-default HTTP router
constructed only from the request-bound private clients and passive current
session authority. It is **not** registered by the production API. No local
TESTNET service/store, broker signing key, provider fallback or API identity
transaction across IPC is introduced. It mirrors existing route method,
request and response validators, same query opt-ins, idempotency keys,
correlation envelope and cache behavior (including identifier-only reveal
without ETag/conditional response). It also fails closed for absent,
revoked or mismatched session, incorrect origin/CSRF, cross-site, disabled
capability and unavailable peer. The additional current-session/origin
checks are intentional security boundaries, not a silent legacy bypass.

Private failure frames can carry a finite allowlisted `legacyError` identifier
for exact known typed service errors. This identifier resolves to a fixed
status/code/message/retryable tuple; the raw error text never crosses the
socket. Unknown IDs, capability or coarse-code mismatch, extra fields, and
attempts to attach a rejection to an unknown outcome fail closed. The
adapter rechecks current session before disclosing a known scoped error.
Known 409/422 business reasons, not-found, reveal errors, service lock and
idempotency conflicts retain the legacy detail. In particular, enrollment
and disconnect emit a qualified rejection only for the known typed 409
business guard before a successful fenced result; revoked, lost commit,
transport loss and arbitrary errors stay unknown. An ambiguous older peer
reply without a known identifier remains coarse; never fabricate exact
legacy details, and never auto-retry an unknown mutation. This additive
staged error format requires exact producer/consumer deployment together;
older strict decoders fail closed rather than accepting new fields.

The local loopback HTTP parity test compares existing router and staged
router response DTOs, status, safe error text/retryability and cache headers
for all public TESTNET routes on synthetic fixtures. Additional actual
disposable PostgreSQL tests distinguish typed rejected actions from
post-commit/transport-unknown behavior. Existing native UDS/mTLS hosted
checks remain mandatory. No production route substitution, migration,
real provider/account operation or deployment is authorized by this stage.

A successful fenced command/admission/retirement result followed by an outer
authority or response error is always outcome unknown, even if that later
error has the same typed text as a known business rejection. Only the known
rejection before successful fenced completion may carry legacy detail.

Current-authority recheck also covers coarse scoped failure codes from
older peers without `legacyError`, including not-flat, outstanding orders,
ambiguous close, preview requirements and receipt conflicts. Only generic
unavailable/unknown results carry no scoped facts. Lost authority before
disclosure of a mutation result or scoped failure becomes outcome unknown.

### Staged private kernel current session authority

The independent `stagedKernelSessionAuthority.ts` is a fixed, dedicated
`ta_paper_testnet_session` LOGIN and `ta_paper_testnet_session_definer` NOLOGIN
contract. The **only** application execution grant is the exact
`ta_testnet.kernel_session_current(bytea,boolean)` function, with a digest
of the current token and explicit passive/fence mode. It validates idle
and absolute expiry, exact stored issuer/subject and active member/tenant,
ready primary runtime binding, required bot/audit grants, canonical PAPER
account, exact account grant and controller anchor. It does not surface
issuer, subject, token hash, directory, credentials, broad account lists or
unrelated profile permissions. Guest, environment-only legacy and fixture
issuer are denied; primary DB-backed imports are a prerequisite. Passive
lookup neither touches idle expiry nor locks authority rows.

The dedicated definer has only explicit column SELECT and minimal
single-column UPDATE rights required for PostgreSQL FOR SHARE locking,
plus exact read/lock RLS policies with false write checks. It owns no
tables or additional functions and cannot log in. The fixed SQL contains
no data mutation, no dynamic SQL and returns only session/member IDs,
revision, expiry and canonical PAPER anchor. The login has no table/schema
`ta` access, no role membership/alias, no foreign database access. Startup
and live readiness verify separate login/definer, exact function
body/signature/search path/language/ACL, column rights, RLS policies and
absence of extra privileges. Drift/unavailable is not verified revocation.

Current local fence holds all seven exact session/identity/binding/account/
grant/anchor row locks through trusted local callback and final current
cut, then commits. No API IPC, provider GET preparation or nested
authority pool query may run under the fence. It deliberately never
releases authority early on a timer while an independent local transaction
could still commit; transport/connection failure or expiry after work
must produce unknown rather than claim rollback. Connection acquisition,
statement and lock waits are bounded; the trusted caller owns the finite
local transaction work. The minimal session projection adds only the
existing account.read/stream.read, bot.manage/audit.read rights, not
profile grants. The watch resolver now takes the same current token as
well as the expected member: no arbitrary scope-only anchor lookup.

The standalone native disposable PG16 fixture is the only provisioning
DDL in this stage. It checks actual role denials, current scope/grant and
revision, passive no-touch, guest/legacy/foreign/expired/fixture denial,
all seven concurrent revocation locks, live ACL drift, watch dispatcher
composition and post-work idle expiry. No production principal, migration,
runtime config, provider call or deployment is changed.

The definer-specific UPDATE lock policy has a separate **RESTRICTIVE**
`WITH CHECK(false)` guard. Its check cannot be OR-bypassed by a permissive
PUBLIC UPDATE policy. Readiness verifies the exact three role-specific
policies and all existing PUBLIC scoped policies on the five FORCE-RLS
tables; no additional/changed PUBLIC policy or missing/altered restrictive
guard is accepted. The disposable fixture proves actual definer UPDATE
denial even under injected permissive PUBLIC drift and confirms readiness
fails closed; ordinary fixed reads and FOR SHARE locks remain functional.
Readiness requires literal Boolean true, never a truthy malformed value.
A rollback-only positive control in the disposable cluster removes the
restrictive guard under injected PUBLIC drift and verifies that the old
permissive-only policy would allow the same no-op UPDATE. Rolling back
restores the guard, and actual UPDATE is denied again.

### Staged API identity/onboarding ports and remaining API composition

The separate staged API identity factory reuses existing session lifecycle
and directory code through trusted fixed pool constructors, without
renaming any secret into B04/B10/B15 or granting membership in old roles.
Legacy direct factory defaults are unchanged. The exact staged API LOGIN
roles are:

* `ta_paper_api_identity` / `TA_API_PAPER_IDENTITY_PASSWORD`: existing
  eight-column web_session SELECT/INSERT/UPDATE/DELETE (needed for real
  issue, touch, tenant switch and revoke), and exact identity projections,
  runtime identity fence, stored primary/guest bindings, profile grants and
  workspace-label read functions.
* `ta_backtest_api_identity` / `TA_API_BACKTEST_IDENTITY_PASSWORD`: only
  existing BACKTEST account and capability projection functions.
* `ta_paper_api_onboarding` / `TA_API_PAPER_ONBOARDING_PASSWORD`: only
  existing onboard/activate and authorized workspace/profile/control/
  display-name/rename procedures.
* `ta_backtest_api_onboarding` / `TA_API_BACKTEST_ONBOARDING_PASSWORD`:
  only existing onboard/activate mirror procedures.

Unlike the narrow kernel digest reader, the trusted API owns normal
web-session creation and mutation through the original server-side
authentication lifecycle. It does not expose the database role to browser
requests. All four roles have exact direct grants and local DB CONNECT
only, no role membership, foreign DB, unrelated table or function,
TESTNET schema/vault/signing access, grant option, object ownership or
schema CREATE. Startup and pre-port access verify the precise role
manifest using separate probe pools; no alias/fallback exists. API
session pools and directory lanes remain distinct, including credentials
and profile lanes, preserving the existing no-nested-pool authority seam.
Policy uses exact current DB-backed primary/invited guest mappings and
the existing approved profile overlay. Environment-only legacy bindings
must first be imported via the approved existing path, not silently
reconstructed. The API request-bound TESTNET port uses only
`auth.readPassive` and never holds API identity locks across IPC.

Revision `b29-split-config.2` first introduced the dedicated session role;
revision `.3` removes four unused PAPER-worker placeholder credentials without
changing the session role. The
kernel must have its own distinct `TA_TESTNET_SESSION_PASSWORD`, unavailable
to API/PAPER profiles. The standalone self-owned PG16 fixture is the only
role provisioning DDL in this stage. It exercises actual two-database
onboarding and mirroring, real session issue/read/touch/tenant switch/
revoke, guest join/removal and profile overlay, current scoped TESTNET
API client checks, direct role denial and live ACL drift. It never
contacts the identity issuer or broker.

Remaining gated prerequisites before full API activation: dedicated
PAPER/BACKTEST linear, BACKTEST replay and PAPER operator adapters (the
existing demo/store, futures, strategy, notices and continuous routes
still construct their old role-bound pools); new full API configuration
and storage validation with these exact roles; signed/validated ingress,
OIDC/session middleware and existing route composition with the staged
HTTP client. The current production API entry point, old pools and
runtime service configuration are untouched. No production role creation,
migration, release, or live user changes.
