# Model and capability usage record

This file records observed session metadata, not recommended models. Missing information is never inferred from task complexity or output style.

| Task | Actual model | Reasoning effort | Capability/tools | Session reference | Rationale / evidence |
|---|---|---|---|---|---|
| U01–U04 | Not fully available in current runtime record | Unavailable | GitHub connector/static source review and repository shell in prior sessions, where recorded | Unavailable | U06 records these gaps. |
| U05–U06 | `gpt-6-luna` was identified for the active model in the available context | Unavailable | Shell/Git and static source/evidence review | Unavailable | Prior task context stated the model; no effort or stable session ID was exposed. |
| P01–P03 | `gpt-6-luna` was identified for the active model in the available context | Unavailable | Shell/Git and static planning/evidence review | Unavailable | No per-task reasoning effort or stable session ID exposed. |
| P04 | `gpt-6-luna` active model | Unavailable | Shell/Git, static document review and repository edits | Unavailable | Current environment did not expose effort or session identifier. |
| D01 | Astra 6.2 (`gpt-6.2-astra`) | High (project owner confirmation in D01-R) | Local shell/Git, static evidence review, official documentation lookup, Markdown authoring and document checks | Stable session reference unavailable | Selected a single transaction boundary for reservations, intents and outbox. Kept research and provider I/O outside that boundary. Governance input commits are pinned in D01. |
| D01-R | Astra 6.2 (`gpt-6.2-astra`, runtime) | Unavailable for this refinement | Shell/Git, document review, public documentation search and graph validation | Stable session reference unavailable | Refined account behavior and scheduling against the approved D01 commit. D01's High effort confirmation applies to D01 only. |
| D02 | Astra 6.2 (`gpt-6.2-astra`, runtime) | Unavailable | Shell/Git, source and evidence inspection, SQL design, offline PostgreSQL grammar and document checks | Stable session reference unavailable | Selected composite account scope, transactional balance checks and confirmed-fill attribution under the D01 architecture. Golden vectors and fault scenarios are proposed. |
| D03 | Astra 6.2 (`gpt-6.2-astra`, runtime) | Unavailable | Shell/Git, evidence review, schema authoring, offline contract/fixture validation and TypeScript generation/compilation | Stable session reference unavailable | Chose one schema vocabulary for HTTP, sockets and frontend types, with explicit scoped replay and operation outcomes. Verification versions and results appear in [D03 fixtures](03-design/D03-contract-fixtures.md). |
| D04 | Astra 6.2 (`gpt-6.2-astra`, lead runtime) | Unavailable | Six parallel research/design agents, lead reconciliation and spot-checks against official documentation, shell/Git, static matrix/schema validation | Stable session reference unavailable | Evaluated 11 named providers, kept rights and environment evidence separate, and selected synthetic coverage pending product-level proof. Research agents used inherited settings; no separate effort or session IDs recorded. |

## Model recommendations versus actual usage

P03's suggested implementation models/reasoning levels are planning recommendations only. They are not records of model usage and must not be copied into this table as actual history. For future tasks, record the model and effort shown by the execution environment, capability used, session reference if exposed, rationale, exact tests, and commit SHA. If one field is unavailable, state that explicitly.
