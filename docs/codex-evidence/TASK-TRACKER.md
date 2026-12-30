# TradeAstra task tracker

Status reconciled by [F05-A](05-verification/F05-A-competition-readiness-audit.md) against paired remote testing snapshots. `Done` for Understand/Plan/Design means evidence delivery, not production approval. R rows describe implemented scope and remaining gates; no entire roadmap task is closed solely by a bounded demo.

## Understand tasks

| ID | Status | Dependencies | Evidence |
|---|---|---|---|
| U01 | Done — baseline recorded | None | [U01](01-understand/U01-baseline.md) |
| U02 | Done — static backend audit | U01 | [U02](01-understand/U02-backend-audit.md) |
| U03 | Done — static frontend audit | U01 | [U03](01-understand/U03-frontend-audit.md) |
| U04 | Done — integration audit | U02,U03 | [U04](01-understand/U04-integration-audit.md) |
| U05 | Done — trading/security audit; blockers remain unresolved | U02–U04 | [U05](01-understand/U05-trading-security-audit.md) |
| U06 | Done — consolidated baseline; not production approval | U01–U05 | [U06](01-understand/U06-consolidated-findings.md) |

## Plan tasks

| ID | Status | Dependencies | Evidence |
|---|---|---|---|
| P01 | Done — requirements proposed; targets unmeasured | U01–U06 | [P01](02-plan/P01-product-requirements.md) |
| P02 | Done — research spec/catalogue/protocol; references outstanding | U01–U06,P01 | [Specification](02-plan/P02-quantitative-strategy-specification.md), [Catalogue](02-plan/P02-strategy-catalogue.md), [Validation](02-plan/P02-validation-protocol.md) |
| P03 | Done — engineering roadmap/dependency graph; technology selection deferred | U01–U06,P01,P02 | [Roadmap](02-plan/P03-engineering-roadmap.md), [Dependency matrix](02-plan/P03-dependency-matrix.md) |
| P04 | Done — governance/tracker/decision records; no application implementation | U01–U06,P01–P03 | [P04 governance](02-plan/P04-development-governance.md), [Backend rules](../../AGENTS.md), [Frontend rules](https://github.com/SolutioneersInfotech/BitbotUI/blob/25e72248d69781959275aae2b3011d4c3c9619b5/AGENTS.md) |

## Design tasks

| ID | Status | Dependencies | Evidence |
|---|---|---|---|
| D01 | Done — architecture selection and capacity model documented. Validation remains pending. | U01–U06, P01–P04, governance rules and decision register | [Architecture](03-design/D01-system-architecture.md), [ADRs](03-design/D01-technology-decisions.md), [Capacity](03-design/D01-capacity-model.md) |
| D01-R | Done — targeted design refinement and graph reconciliation | Approved D01 | [Refinement](03-design/D01-R-architecture-refinement.md) |
| D02 | Done — domain, schema, ledger, concurrency and migration design. Deployment and fixture execution pending. | Approved D01 and D01-R | [Domain](03-design/D02-domain-model.md), [DDL](03-design/D02-postgresql-schema.sql), [Ledger](03-design/D02-financial-ledger.md), [Transactions](03-design/D02-transactions-and-concurrency.md), [Migration](03-design/D02-migration-plan.md) |
| D03 | Done — v1 wire, event and adapter designs. UX01 provisional pending visual approval. Runtime conformance pending. | D01, D01-R and D02 | [API and workflow index](03-design/D03-api-contracts.md), [OpenAPI](03-design/D03-openapi.yaml), [events](03-design/D03-event-contracts.md), [ports](03-design/D03-integration-ports.md), [fixtures and verification](03-design/D03-contract-fixtures.md) |
| D04 | Done — documentary feasibility and data-plane design. Provider entitlement, account/product conformance and candidate qualification pending. | D01, D01-R, D02, D03 and P02 catalogue | [Provider matrix](03-design/D04-provider-feasibility-matrix.md), [instruments](03-design/D04-instrument-catalogue.md), [strategy data](03-design/D04-strategy-data-matrix.md), [ingestion](03-design/D04-market-data-architecture.md), [history](03-design/D04-historical-data-design.md), [adapter fixtures](03-design/D04-adapter-conformance.md) |
| D05 | Done — quantitative, simulation, risk, portfolio and execution design. Synthetic reference cases only. | D01/D01-R, D02–D04 and P02 | [Features](03-design/D05-quantitative-engine.md), [strategies](03-design/D05-strategy-specifications.md), [replay and PAPER](03-design/D05-backtest-and-paper-engine.md), [risk and exits](03-design/D05-portfolio-risk-and-profit-management.md), [order transitions](03-design/D05-execution-state-machines.md), [isolation](03-design/D05-execution-environment-isolation.md), [profile inventory](03-design/D05-provider-environment-matrix.json), [qualification](03-design/D05-qualification-protocol.md), [vectors](03-design/D05-golden-vectors.json) |
| D06-A | Done — operational design and synthetic evidence mapping. Deployment, containment closure and release gates pending. | D01/D01-R, D02–D05 and P03 canonical graph | [Deployment](03-design/D06-A-deployment-architecture.md), [security](03-design/D06-A-security-architecture.md), [flight recorder](03-design/D06-A-observability-and-flight-recorder.md), [capacity](03-design/D06-A-scalability-and-capacity.md), [testing](03-design/D06-A-testing-strategy.md), [CI/CD and release](03-design/D06-A-cicd-and-release.md), [recovery](03-design/D06-A-disaster-recovery.md), [runbooks](03-design/D06-A-operational-runbooks.md), [costs](03-design/D06-A-infrastructure-costs.md), [Build handoff](03-design/D06-A-build-readiness.md) |
| D06-B (UX01 + UX02) | Done — core frontend design, offline source baseline and proposed screen concepts. Owner visual approval and implementation tests pending. | D01-R, D02–D05 contracts, D06-A at 552e273 | [Assessment](03-design/D06-B-competitive-ux-audit.md), [design system](03-design/D06-B-design-system.md), [navigation](03-design/D06-B-information-architecture.md), [screens](03-design/D06-B-screen-specifications.md), [architecture](03-design/D06-B-frontend-architecture.md), [Classic](03-design/D06-B-chart-preservation-and-ab-testing.md), [tests](03-design/D06-B-frontend-testing.md), [roadmap](03-design/D06-B-frontend-migration-roadmap.md), [visual review](03-design/D06-B-ux02-visual-concepts.md) |


## Outstanding owner and submission evidence

All items below are **open**. Design completion does not close an item. Keep incident details private and link only sanitized attestations.

| Item | Accountable owner | Evidence needed |
|---|---|---|
| SEC-OWNER · immediate public-repository containment | Repository/account owner, with issuer and operations owners | Confirm reachable order paths disabled, affected keys/credentials revoked, present-tree scans and historical/log assessment separately recorded. Any history remediation needs explicit authorization. [Closure criteria](03-design/D01-R-architecture-refinement.md#immediate-owner-containment--open) |
| Q-EQ · exact strategy equations | D05 quant design | D05 specifies four foundational families and eight priority profiles. Complete remaining profiles/variants and validate against frozen inputs before qualification. [Specification](03-design/D05-strategy-specifications.md) |
| Q-GOLD · golden vectors | D05 quant design | D05 supplies [synthetic reference vectors](03-design/D05-golden-vectors.json). Add remaining candidate vectors and independent implementation, chart parity, concurrency and recovery test evidence. |
| Q-REF · primary research | R16 research owner | D05 records limited primary-source evidence in the [strategy specification](03-design/D05-strategy-specifications.md). Complete claim-to-source mapping and independent applicability review for 15 families/50 hypotheses. |
| CAP-PROOF · product and provider eligibility | D04 integration owner | [D04 documentary review](03-design/D04-provider-feasibility-matrix.md) available. Open: dated product/master snapshots, commercial rights, applicable account/mode, sizing and recovery proofs, observed depth and quotas, independent [fixture results](03-design/D04-adapter-conformance.md). |
| COMP-RULES · official stage labels and eligibility | Project owner / submission lead | Dated organizer rules URL/version and stage names, entrant/project eligibility and required evidence mapped to each stable directory. |
| COMP-TIME · official deadline | Project owner / submission lead | Organizer source and applicable event/round, date, exact time, timezone and submission method. Record any changes and receipt privately as appropriate. |

## Roadmap implementation tasks

R tasks have the evidence-backed statuses below; pending work is not implied complete by merged increments. Start/merge/release gates remain in the [canonical graph](02-plan/P03-dependencies.json). [F05-A](05-verification/F05-A-competition-readiness-audit.md) separates competition completion from production extensions.

| ID | Priority | Status | Dependencies | Planning evidence |
|---|---|---|---|---|
| R01 | P0 | B01 code verified; issuer revocation, historical exposure and deployment containment open | [Graph](02-plan/P03-dependencies.json), R01 | [P03 R01](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R02 | P0 | B01 code verified; external execution denied; deployed route-owner verification open | [Graph](02-plan/P03-dependencies.json), R02 | [P03 R02](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R03 | P0 | Partial — frozen canonical package plus additive opt-in futures/broker contracts integrated; paired pin verified in F05-A; broader operation coverage/release signoff open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R03 | [P03 R03](02-plan/P03-engineering-roadmap.md#3-shared-interfaces-to-freeze-before-parallel-implementation) |
| R04 | P0 | Partial — session and stream foundation verified; issuer integration and wider containment open | [Graph](02-plan/P03-dependencies.json), R04 | [P03 R04](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R05 | P1 | Partial — B03 PostgreSQL and B08/B12/USD-18 bounded financial migrations verified; general D02 schema and production operations open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R05 | [P03 R05](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R06 | P1 | Partial — B11/B12 synthetic terminal, F03 multi-market and F04 broker UI integrated; private legacy migration and production issuer rollout open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R06 | [P03 R06](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R07 | P1 | Partial — synthetic replay and [B12.1 public Delta](04-implementation/B12.1-market-data-gateway.md) verified; production entitlements and rollout open | [Graph](02-plan/P03-dependencies.json), R07 | [P03 R07](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R08 | P1 | Partial — B08 durable offline dispatch, B13 Delta read/manual testnet and F04 two virtual brokers integrated; venue cancellation/automation qualification and F04 independent review open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R08 | [P03 R08](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R09 | P1 | Partial — B08-A durable decisions/intents and lookup recovery verified; B08-B spot fills/FIFO and [B12.3-A synthetic linear futures](04-implementation/B12.3-A-futures-foundation.md); [B12.3-B dated-cut perpetual funding and liquidation reconciliation](04-implementation/B12.3-B-perpetual-margin.md); [B12.3-C synthetic strategy bridge](04-implementation/B12.3-C-futures-strategies.md); general reconciliation pending | [Graph](02-plan/P03-dependencies.json), R09 | [P03 R09](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R10 | P1 | Partial — synthetic risk and staged reservations verified; B08-B spot reservations and [B12.3-A bounded futures margin](04-implementation/B12.3-A-futures-foundation.md); [B12.3-B isolated perpetual margin](04-implementation/B12.3-B-perpetual-margin.md); grouped allocation and qualified broker margin models open | [Graph](02-plan/P03-dependencies.json), R10 | [P03 R10](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R11 | P1 | Partial — BACKTEST/PAPER isolation and owner-reported manual testnet entry/reconcile/reduce-only closure; cancellation, autonomous venue and owner containment gates open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R11 | [P03 R11](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R12 | P1 | Partial — fill-based accounting, ATR/trailing protected reductions while paused; general multi-tier profit booking/scale-out and venue protection open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R12 | [P03 R12](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R13 | P2 | Partial — CR-01 slice and [B12.2](04-implementation/B12.2-foundational-strategies.md) TA-002/003/004 synthetic research evaluators and [B12.3-C four synthetic futures variants](04-implementation/B12.3-C-futures-strategies.md); broader integration gated by R07/R10 | [Graph](02-plan/P03-dependencies.json), R13 | [P03 R13](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R14 | P2 | Partial — B09 deterministic replay and B12 multi-market synthetic backtests verified; licensed historical/OOS/walk-forward qualification open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R14 | [P03 R14](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R15 | P2 | Partial — spot/futures durable synthetic and mock continuous PAPER, four families/six frames and multiple isolated wallets integrated; qualified real-data enrollment blocked ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R15 | [P03 R15](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R16 | P2 | Partial — P02 candidate briefs and limited D05 primary-source coverage; full independently verified reference/applicability register pending | [Graph](02-plan/P03-dependencies.json), R16 | [P03 R16](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks), [P02 research protocol](02-plan/P02-validation-protocol.md#10-primary-research-references--required-research-deliverable) |
| R17 | P2 | Partial — competition synthetic terminal, F01 picks/inbox, F02 catalogue/charts, F03 multi-market and F04 broker workspace integrated; final UX/review/submission gates open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R17 | [P03 R17](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R18 | P3 | Partial — visual modernization verified in B04-B; owner approval and auth identity coordination open | [Graph](02-plan/P03-dependencies.json), R18 | [P03 R18](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R19 | P3 | Partial — Flight Recorder, B14 health/worker/container diagnostics verified; production telemetry, retention, alerting and disaster recovery open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R19 | [P03 R19](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R20 | P3 | Partial — CI, versioned migrations, Windows launcher and private container rehearsal verified; stage evidence packaging, qualified hosting and restore/roll-forward/rollback proof open ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R20 | [P03 R20](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R21 | P3 | Pending — competition 100-user/100-WS/100-bot/50-REST-per-second measurements and resource-isolation evidence not located; no capacity claim ([F05-A](05-verification/F05-A-competition-readiness-audit.md)) | [Graph](02-plan/P03-dependencies.json), R21 | [P03 R21](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R22 | P3 | Pending — remaining families/candidates, must not block R21 competition tests | [Graph](02-plan/P03-dependencies.json), R22 | [P03 R22](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |

## Status evidence policy

Do not change a task to complete because a plan exists. Require merged implementation commit, exact test commands/results, independent review for critical paths, known limitations and linked evidence. Security containment status distinguishes: secret revocation/rotation (owner evidence), current-tree scan, Git-history scan, log exposure review, and any authorized history remediation. Never place secret values in tracker.

**D06-B-R — design delivered.** [Opportunity feed and scope](03-design/D06-B-R-expert-picks-design.md). Expert Picks and the private in-app inbox enter competition after the first slice. Implementation, external delivery and owner UX sign-off are pending. B01 proceeds independently.

[B01 implementation and operational gates](04-implementation/B01-security-containment.md) · Code 20b5fb22. B02 offline work can proceed.

[B02 implementation and checks](04-implementation/B02-contract-foundation.md). No dependency graph changes.

[B03 implementation and verification](04-implementation/B03-postgresql-foundation.md).

B04-A foundation verified in both repositories. [B04-A evidence](04-implementation/B04-A-session-api-foundation.md)

B04-B records the visual modernization increment for R18 and R06. [B04-B evidence](04-implementation/B04-B-visual-modernization.md)

B05 delivers the first-slice increment for R07 and R13. [B05 evidence](04-implementation/B05-market-data-features.md)

B06 delivers the CR-01 evaluator increment for R13. [B06 evidence](04-implementation/B06-strategy-engine.md)

B07 delivers the synthetic Risk Guardian and staging increment for R10. [B07 evidence](04-implementation/B07-risk-guardian.md)

B08-A delivers partial R08/R09/R11 with durable offline entry admission and fenced dispatch. B08-B and canonical release gates remain pending. [B08-A evidence](04-implementation/B08-A-durable-execution.md)

B08-B delivers bounded synthetic fill/fee accounting, FIFO, projections, exit reservations and local stage recovery for partial R09/R10/R12. Simulator matching, grouped admission and continuous Profit Manager remain pending. [B08-B evidence](04-implementation/B08-B-financial-ledger.md)

B09 implements the bounded Alpha Lab synthetic backtest for R14. Historical inputs, wider integration and qualification remain gated. [B09 evidence](04-implementation/B09-backtesting-engine.md)

B12.3-A implements the fenced, isolated synthetic linear futures foundation for partial R09/R10. Perpetual qualification, multi-market integration and external execution remain gated. [Evidence](04-implementation/B12.3-A-futures-foundation.md)

B12.3-B adds synthetic USD perpetual funding, maintenance monitoring and durable reduce-only liquidation to partial R09/R10. Provider qualification, multi-asset integration and external execution remain open. [Evidence](04-implementation/B12.3-B-perpetual-margin.md)

B12.3-C adds isolated BACKTEST/PAPER futures strategy runs, causal matching and bounded cash-settled dated roll. R09/R10/R13/R14/R15 remain partial. [Evidence](04-implementation/B12.3-C-futures-strategies.md)

B12.4-A connects the synthetic futures runtime to the authenticated API and pins the additive BitbotUI client. R06/R17 remain partial. Real-data enrollment and provider execution remain open. [Evidence](04-implementation/B12.4-A-futures-api.md)

B12.4-B integrates the authenticated synthetic futures terminal in BitbotUI. R06/R17 remain partial, with real-data enrolment, external execution, and live authorization open. [Evidence](04-implementation/B12.4-B-futures-terminal.md)

B13.2-A adds a local owner-gated SANDBOX execution and reconciliation harness. R08/R09/R11 remain partial pending venue write conformance, external operational containment, and full financial integration. [Evidence](04-implementation/B13.2-A-testnet-execution.md)

B13.2-B adds isolated browser-independent continuous synthetic futures PAPER, versioned cadences, and a qualified read-only Delta observer. R07/R08/R11/R13/R15/R17 remain partial pending qualified real-data execution, confirmed venue conformance, and later UI integration. [Evidence](04-implementation/B13.2-B-continuous-futures.md)

B13.2-B-R integrates the owner’s Delta sandbox corrections and records owner-verified BTCUSD entry, reconciliation and reduce-only closure. Cancellation conformance and autonomous venue execution remain open. [Regression evidence](04-implementation/B13.2-B-R-broker-regression.md)

B13.2-B2 adds fail-closed Delta BTCUSD market PAPER metadata and feature preparation. R07/R08/R09/R10/R11/R13/R15/R17 remain partial. Real-data enrollment requires verified rights, an exact sub-cent financial profile, and confirmed funding evidence. [Evidence](04-implementation/B13.2-B2-real-market-paper.md)

B13.2-B2-R adds reviewed `usd-18.1` accounting and fixture-only matcher-to-ledger reconciliation. Real-data PAPER enrollment remains blocked on rights, terms, confirmed funding and execution qualification. Existing R gates remain partial. [Ledger evidence](04-implementation/B13.2-B2-R-high-precision-ledger.md)

B13.2-B2-F integrates the normalized mock BTCUSD lifecycle with fenced continuous PAPER, four strategies and USD-18 accounting. Real-data activation remains gated on rights, venue terms, final funding and execution qualification. No canonical release gate is closed by the fixture. [Lifecycle and PowerShell demo](04-implementation/B13.2-B2-F-market-paper-lifecycle.md)

B13.2-C adds scoped continuous PAPER controls, comparison and worker details for synthetic and mock fixtures. Real-data, autonomous SANDBOX and LIVE remain blocked. [Verification and screenshots](04-implementation/B13.2-C-bot-dashboard.md)

B14-A reconciles current implementation with operational gates. Unified reviewer startup, optional identical-tape comparison and local health diagnostics are implemented. R01/R02 owner containment, real-data rights/funding/venue qualification, autonomous SANDBOX/LIVE release, capacity validation and official competition requirements remain open. Existing partial R statuses remain partial. [Readiness evidence and gate matrix](04-implementation/B14-A-operational-readiness.md)

B14-B delivers private container roles and verifies replay ownership recovery. Two isolated database suites and a protected synthetic container rehearsal passed. Railway activation, production identity enrollment, containment, network qualification and backup restore remain open. [Evidence](04-implementation/B14-B-deployment.md)

F01 implements the bounded synthetic Expert Picks profile, durable in-app inbox, authenticated workspace, immutable histories and PAPER parameter previews. External channels are disabled. General live-data publication, owner security containment, qualified staging activation and official submission requirements remain open. [F01 evidence and screenshots](04-implementation/F01-expert-picks-notifications.md)

## F05-A current competition reconciliation

Paired baselines: Predator `0e72b4104f3d8b63dbdd73114fbcfec40975e6a9`, BitbotUI `78aaf3ea3cd972d421ab8c1e396083f911e99a5c`. [Authoritative readiness/remaining plan](05-verification/F05-A-competition-readiness-audit.md).

| Increment | Current status | Evidence |
|---|---|---|
| B01–B14 | Implemented bounded increments; full R/release gates remain partial, as detailed above | [Implementation directory](04-implementation/), [F03-B3 verification](05-verification/F03-B3-integrated-acceptance.md) |
| F01 | Implemented synthetic picks and durable in-app inbox; external channels inactive | [F01](04-implementation/F01-expert-picks-notifications.md) |
| F02-A/F03-A | Implemented authenticated catalogue routes; no eligibility expansion | Frontend baseline history `9b54ed3`; F05-A paired snapshot |
| F02-B/C/R | Implemented authorized HLC chart handoff and gated Classic/Astra shared viewport; missing OHLC/indicators not invented | [F03-B3](05-verification/F03-B3-integrated-acceptance.md), frontend history through `76806dd` |
| F03-B1/API/B2/B3 | Integrated synthetic multi-market lifecycle and UI; initial profiles/one successor/eight-wallet cap retained | [Backend](04-implementation/F03-B1-A-multimarket-api.md), [Acceptance](05-verification/F03-B3-integrated-acceptance.md); frontend F03-B2 evidence at paired SHA |
| F04-A | Integrated two synthetic brokers and immutable authorized account bindings, receipt conflict correction; independent review pending | [F04-A](04-implementation/F04-A-broker-selection.md) |
| F04-B | Integrated broker/account UI; focused and Chromium evidence, post-merge CI passed; review remains open | [Pinned frontend report](https://github.com/SolutioneersInfotech/BitbotUI/blob/78aaf3ea3cd972d421ab8c1e396083f911e99a5c/docs/codex-evidence/04-implementation/F04-B-broker-selection-ui.md) |
| F05-A | Audit delivered; conditional competition readiness, no production approval | [Audit and prioritized N01–N08 plan](05-verification/F05-A-competition-readiness-audit.md) |
| F05-N01–N08 | Pending — proposed remaining work, not completed by this audit | F05-A: rules/deadline, containment, review, capacity, stage/submission packaging, UX, conditional protected hosting and claim qualification |

All eight lifecycle stages retain provisional names; official organizer verification is pending. Review/Deploy/Automate placeholder directories do not establish completed stage evidence. Existing implementation-contained reviews/CI/rehearsals should be linked, not replaced or relabeled as live deployment. No test was rerun for this audit. LIVE remains disabled.

B15-A1 adds the standard PostgreSQL runtime and continuous worker entrypoints, explicit non-fixture issuer/member/account admission, and forward identity-fence migration. [Implementation and local activation prerequisites](04-implementation/B15-A1-standard-runtime.md). R04/R06 remain partial: approved external issuer activation, full RBAC, security/SQL review and production release gates remain open. The reviewer demo and explicit legacy entry are preserved. No LIVE or autonomous Delta activation.

B15-A2a provides built-in provider-neutral OIDC discovery/code+PKCE/JWKS verification for normal runtime and explicit non-fixture provisioning. [Evidence and qualification limits](04-implementation/B15-A2a-oidc-auth.md). R04 remains partial: real registered-client/browser acceptance, provider logout propagation and independent review remain open. No fixture fallback, LIVE or Delta autonomous execution is enabled.

B15-A2 consolidation merges owner-approved OIDC into testing and integrates the independent local HTTPS public-origin/listener prerequisite through a separately reviewed branch. [Lineage, checks, startup configuration and remaining activation gates](04-implementation/B15-A2-backend-consolidation.md). Independent merge-scope security review passed; real issuer activation, provider logout, multi-replica login and owner containment remain open. Hosted/full PostgreSQL checks are mandatory merge gates; LIVE and autonomous Delta remain disabled.

B15-A3 implements opt-in database-backed OIDC identity onboarding, explicit bounded issuer policy, preservation-only adoption, scoped authorization and durable worker discovery. [Evidence and actual verification limits](04-implementation/B15-A3-database-onboarding.md). Feature branch is for review, not merged. Real registered-client existing/new-user Auth Service acceptance and owner policy activation remain pending. LIVE and autonomous Delta remain disabled.
