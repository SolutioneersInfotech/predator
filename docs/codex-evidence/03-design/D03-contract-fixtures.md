# D03 · Contract fixtures and conformance gates

The [fixture document](D03-fixtures-v1.json) contains synthetic instances. Each case names a definition in the [v1 schema bundle](D03-contracts-v1.schema.json), the expected validity and the instance. IDs, timestamps, cursors and hashes are fixtures. They do not establish venue support, availability, verified financial performance or possession of a valid ticket.

## Wire examples

| Sequence | Request | Expected observable result |
|---|---|---|
| Bootstrap | GET /api/v1/session, then GET /api/v1/modes/PAPER/accounts and the selected account's /overview | Mode/account scope, health, provenance and account sequence returned. Render zero_value as known USD 0.00 and missing_fx as unavailable. One overview request populates the command center. |
| Validate | POST .../bot-previews with valid_bot_draft and session CSRF token | 200 preview_ok with proof or 200 preview_denied with actionable issues. Structurally invalid data returns 422 validation_error. No risk reservation or started bot. |
| Confirm | POST .../bots with previewId + draftHash, If-Match: "10", CSRF token and fresh Idempotency-Key | 202 accepted_is_pending and Location pointing to getOperation. Reuse unchanged key after lost reply and get the same operation. A changed hash returns 409 key_conflict. Authoritative stale preview requires fresh validation. |
| Observe partial execution | Read partial_fill, negative_linear_price and fill_event | One confirmed lot of three and two remaining. Only a verified negative-price-eligible linear spec permits the synthetic price. Confirmed fee shares total .01. feeStatus=incomplete means listed fees may be partial. |
| Recover uncertainty | Read pending_reconciliation after submit timeout | UNKNOWN and case identity visible. Cached available capital cannot release the hold. Reconciliation completes the operation against confirmed history. |
| Resume | Send socket_resume after ticket authentication | Server authorizes scope and delivers only matching events after cursor. resnapshot requires new snapshot and cursor before applying deltas. |
| Research | POST /api/v1/backtests with replay_experiment, poll run_progress | A private BACKTEST wallet supplies progress and result/confirmed simulated fills. A PAPER scope is a schema error for Run. |

The fixtures include negative shapes for injected tenant ownership, unsupported LIVE, numeric/NaN/infinite financial fields, fractional lots, mismatched event type/payload, unsupported global topic, missing preview proof, fictitious money, incomplete handoff and missing limit price. General structural validity is only the first gate. For example a syntactically valid tenant UUID still needs grant resolution.

## Reproducing static validation

Run from the design directory using the indicated versions in a disposable tool environment. These commands do not start Predator, connect to an account or apply SQL.

```python
from pathlib import Path
import json, yaml
from jsonschema import Draft202012Validator, FormatChecker
from openapi_spec_validator import validate

spec = Path("D03-openapi.yaml").resolve()
validate(yaml.safe_load(spec.read_text()), base_uri=spec.as_uri())
definitions = json.loads(Path("D03-contracts-v1.schema.json").read_text())["$defs"]
for definition in definitions.values():
    Draft202012Validator.check_schema(definition)
for case in json.loads(Path("D03-fixtures-v1.json").read_text()):
    root = {"$defs": definitions, "$ref": "#/$defs/" + case["schema"]}
    validator = Draft202012Validator(root, format_checker=FormatChecker())
    assert validator.is_valid(case["instance"]) == case["valid"], case["case"]
```

**Executed in D03.** openapi-spec-validator 0.9.0 validated the OpenAPI 3.1 document from its local file URI. jsonschema 4.26.0 checked 125 named definitions and all 19 expected-valid and 14 expected-invalid instances. An index check matched all 63 unique operation IDs, routes and methods to the workflow table. It also checked path parameters, CSRF headers and the idempotency/Location contract for 202 responses.

openapi-typescript 7.10.1 resolved the local schema file and emitted TypeScript declarations in scratch storage. TypeScript 5.9.3 compiled a strict consumer (`tsc --noEmit --strict --lib es2020,dom consumer.ts`) reading the 200 overview response and string fill price. Compile-time negative assertions checked that LIVE and numeric fill prices are rejected. This smoke check covers generated types. The future client implementation should use those path types with a same-origin fetch wrapper that handles credentials, bounded retry, CSRF, If-Match, Idempotency-Key, structured errors and runtime decoding.

## Required implementation checks

| Mock integration or security case | Acceptance criteria |
|---|---|
| Session renewal/revocation and tenant switch during stream replay | Rotate CSRF/session, invalidate old tickets and snapshots, close prior streams and clear caches. Revoked identity cannot obtain additional data or command status by guessing an ID. |
| Scope leakage through lists, filtered history, snapshots or pagination | Test two tenants and same-tenant members with different account grants. Reject foreign IDs and modified cursor filters or mode. No cross-account event or archive link delivered. |
| Registration and eligibility change between preview and confirmation | Disable stale choice and return revision/field reason. Second mock provider appears solely via capability and product metadata. An unsupported strategy never becomes RSI by default. |
| Cross-mode or cross-account submission | PAPER/BACKTEST cannot resolve an external execution adapter or credential. Two connections to the same canonical account share one reservation budget. Cross-account display does not create portfolio-wide limit enforcement. |
| Lost response, duplicate key or conflicting concurrent edits | One local intent/reservation/operation. Same key/different request conflicts. Stale revision fails without a second financial effect. Ambiguous external acceptance remains UNKNOWN. |
| Partial fill racing cancel/flatten, repeated event or restart | Fill lots and fees conserved across child allocations, duplicate has no second posting, reduce quantity never exceeds eligible remaining leg. Block disconnect with unknown orders, incomplete handoff or local-only protection. |
| Socket filtering, retention gap, overload, stale ticket, entitlement change | No global broadcast, duplicate ignored, scope and payload validated, last cursor never advances past lost financial events. Resnapshot on overflow/expired retention. Reauthorization occurs before any replay on reconnect. |
| UI analytics, charts and portfolio projection | Align UTC context/spec/source/timeframe, label simulated/stale data, avoid converting absence to zero, omit unsupported metrics and render evidence provenance with research status. Recompute result hashes from the pinned experiment. |
| Unavailable notification/advice services or disabled extension | Core account protections and ledger progress continue. Advice cannot mutate an order, budget, strategy selection or release eligibility. |

Runtime HTTP, WS, database, adapter and end-to-end UX checks above remain pending. D04 verifies actual provider/product semantics. D03 records no production readiness, release approval or security containment closure.
