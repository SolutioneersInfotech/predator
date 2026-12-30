# Predator backend repository guidance

Read this file and the frontend `../BitbotUI/AGENTS.md` for cross-repository changes. Before each task, read the task request, relevant U01–U06 evidence in `docs/codex-evidence/01-understand/`, and applicable P01–P04 plans. Follow task dependencies and shared-contract freeze gates.

## Architecture and module boundaries

- Target a production-grade, horizontally scalable, broker-agnostic platform. Prefer a modular monolith with high cohesion, explicit ports/adapters, dependency inversion, typed contracts and dependency injection. Do not introduce microservices or infrastructure without measured need and Stage 3 decision records.
- Keep strategy, risk, portfolio/accounting, backtest and profit-policy cores independent of HTTP, database, provider SDKs, brokers and credentials. Strategies emit deterministic target positions/intents and never call broker APIs.
- Separate market-data providers from execution brokers. Provider adapters expose capabilities and normalized data through explicit interfaces. Adding a provider should require adapter implementation/registration, not edits to stable core algorithms.
- Enforce module direction: transport/routes -> application orchestration -> domain; adapters implement domain/application ports. Domain must not import routes, persistence models, CCXT/venue SDKs, network clients or environment configuration.
- Use typed schemas for identity/tenant/account, instrument and units, market data, strategy/config/version, mode, risk decision, intent/order/fill/position, events and errors. Reject unsupported combinations explicitly.

## Financial correctness and execution

- Every order path (manual, bot, profit exit, test/sandbox) passes through server-side identity, mode validation, deterministic risk, atomic capital/exposure reservation and centralized execution gateway.
- Persist idempotent order intent before provider submission. Never blindly retry ambiguous order writes. Reconcile by stable client ID/order history before retry. Represent UNKNOWN distinctly from rejected/filled.
- Normalize accepted/pending/partial/filled/cancelled/rejected/expired/unknown states. Only confirmed fills affect positions or P&L. Handle partial fills and remaining quantity explicitly.
- Use instrument metadata for tick/lot, currency, contract type/multiplier, sessions, expiry/roll and sizing units. No hardcoded BTC/venue assumptions in core code. Unknown/stale metadata fails closed.
- Financial accounting is deterministic and fill-based. Explicitly model fees, FX, financing/funding/borrow, dividends, taxes/levies and contract rolls where applicable. Do not silently round financial values or treat absent values as zero.
- Stop-loss, take-profit, profit booking, drawdown, leverage, margin and exposure controls are enforced by server-side domain policies. UI parameters are never the enforcement mechanism.
- BACKTEST and PAPER cannot load live credentials or instantiate a live adapter. SANDBOX uses separate credentials/endpoints/state. LIVE remains disabled until separate release approval and operational arming.
- Durable workers require leases/fencing, idempotent events, bounded queues, backpressure, restart reconciliation and graceful shutdown. Do not depend on process-local maps as the source of truth.

## Security and tenancy

- Never add secrets, credentials, tokens, signatures, signed request payloads, raw sensitive provider responses or unredacted account data to source, fixtures, logs, reports or commits.
- Credentials are handled only in server-side secret/encryption boundary, scoped by tenant/user/provider/account/mode, least-privileged, revocable and rotatable. Do not log values. Use mocks in tests.
- Derive identity from verified auth context, never request-body user IDs. Every database query and event subscription must enforce owner/tenant scope.
- Validate all inputs at boundaries, fail closed on unknown mode, instrument, capability, risk data or authorization. Rate limits and provider quotas must be distributed when horizontally scaled.
- Preserve historical exposure evidence without printing values. Current-tree scanning, history scanning, secret revocation/rotation, and authorized history remediation are separate activities. Do not rewrite history without explicit repository-owner authorization.

## Persistence, APIs and events

- Financial writes use explicit transactions/atomic transitions where supported; define durable consistency for intents, fills, positions, reservations and audit events. Use versioned migrations, indexes, uniqueness constraints and safe roll-forward/backward procedures.
- API schemas/status/error enums and WebSocket event schemas are versioned and contract-tested with BitbotUI. Preserve backward compatibility or document coordinated migration. Include pagination and tenant scope.
- Events have stable IDs, correlation IDs, ordering/replay semantics and authorized consumers. Do not broadcast private bot/account data globally.
- Errors are typed/actionable at boundaries and do not include credentials/provider secrets. Internal telemetry records sanitized codes and correlation IDs.

## Strategy and research

- Strategy evaluation is deterministic, side-effect free and runs on normalized closed data with injected clock, versioned configuration and checkpoint state. No look-ahead, incomplete-candle decisions or duplicate signal execution.
- Share feature calculations by compatible input/version/entitlement. Strategy composition must be typed and cycle-checked. Keep broker, risk and strategy responsibilities separate.
- RSI/MA are baselines, not profitability evidence. The 15 strategy families and 50 candidates are research scope. No profitability, broker capability or performance claims without independent evidence.
- Backtests record code/data/config/simulator hashes, point-in-time universe, costs, sessions, rolls, partial fills and uncertainty. PAPER has isolated simulated ledger. Research workloads cannot starve risk, execution or protective exits.

## Coding, errors and precision

- TypeScript strictness and existing project conventions apply. Keep domain values/unit names explicit; avoid `any` at financial/auth/provider boundaries. Validate runtime data with shared schemas.
- Keep functions focused and dependencies explicit. Reuse existing safe modules; avoid unnecessary rewrites and duplicate abstractions.
- Do not use binary floating point as authoritative financial ledger storage/calculation without an explicit precision policy and tests. Use instrument/currency precision and deterministic rounding at adapter boundary; preserve source fill precision.
- Do not swallow errors or convert provider failures into valid empty/zero financial results. Distinguish unavailable, stale, unknown, rejected and zero.
- Migrations, external calls, retries and state transitions must be safe under failure, concurrency and replay.

## Testing, observability and performance

- Add/update unit, contract, property, integration-with-mocks and failure-injection tests for behavior changed. Required coverage includes unauthorized/cross-tenant access, mode isolation, duplicate intents, accepted-then-timeout, partial fills, restart recovery, stale data, precision, risk boundaries and accounting.
- Tests use synthetic fixtures and mocked adapters. Never use production credentials/accounts or execute trades. Sandbox use requires explicit scope and separate credentials.
- Run relevant tests/build/type checks. Report exact commands and results. Never silently skip failing checks or claim unexecuted verification.
- Add structured logs, metrics, traces, health checks and alerts with redaction and correlation IDs. Measure before optimizing. Protect risk/execution queues with priorities, bulkheads and backpressure.
- P01 capacity numbers are proposed/unmeasured until reproducible benchmark evidence exists. Test API, WebSocket, bots, data, execution/reconciliation and research workers independently, plus noisy-neighbor and recovery behavior.

## Codex workflow

- Use unique task IDs, bounded scopes, explicit dependencies and acceptance criteria. Read this file and evidence prerequisites before every task.
- Use isolated branches/worktrees and agents only after shared interfaces are frozen. Keep one owner for shared schemas, order states, units, tenant identity and risk/accounting semantics.
- Require independent review for security, credential handling, tenant isolation, financial accounting, risk and execution-critical changes.
- Record actual model, reasoning effort, capability, session reference, rationale, tests and commit SHA where available. Do not invent missing metadata.
- Keep application changes, evidence updates and unrelated cleanup in appropriately scoped commits. Do not push to `main`.
- Never expose credentials, access production accounts or execute trades during development/testing.
