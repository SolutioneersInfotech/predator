# Model and capability usage record

This file records observed session metadata, not recommended models. Missing information is never inferred from task complexity or output style.

| Task | Actual model | Reasoning effort | Capability/tools | Session reference | Rationale / evidence |
|---|---|---|---|---|---|
| U01–U04 | Not fully available in current runtime record | Unavailable | GitHub connector/static source review and repository shell in prior sessions, where recorded | Unavailable | U06 records these gaps. |
| U05–U06 | `gpt-6-luna` was identified for the active model in the available context | Unavailable | Shell/Git and static source/evidence review | Unavailable | Prior task context stated the model; no effort or stable session ID was exposed. |
| P01–P03 | `gpt-6-luna` was identified for the active model in the available context | Unavailable | Shell/Git and static planning/evidence review | Unavailable | No per-task reasoning effort or stable session ID exposed. |
| P04 | `gpt-6-luna` active model | Unavailable | Shell/Git, static document review and repository edits | Unavailable | Current environment did not expose effort or session identifier. |
| D01 | `gpt-6.2-astra` (runtime declaration) | Unavailable | Local shell/Git, static evidence review, official documentation lookup, Markdown authoring and document checks | Stable session reference unavailable | Selected a single transaction boundary for reservations, intents and outbox. Kept research and provider I/O outside that boundary. Governance input commits are pinned in D01. |

## Model recommendations versus actual usage

P03's suggested implementation models/reasoning levels are planning recommendations only. They are not records of model usage and must not be copied into this table as actual history. For future tasks, record the model and effort shown by the execution environment, capability used, session reference if exposed, rationale, exact tests, and commit SHA. If one field is unavailable, state that explicitly.
