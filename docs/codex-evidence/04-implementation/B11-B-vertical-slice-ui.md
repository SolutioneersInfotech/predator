# B11-B · First Vertical Slice Frontend Integration

Both repositories use branch `codex/build-b11b-vertical-slice-ui`.

| Repository | Baseline | Implementation |
|---|---|---|
| BitbotUI | `ac330586701b85d2e9cec76517645258bbdd297d` | `7e986c0fff2b85e71c3aa4b73ec90eff527b4e64` |
| Predator | `bca08a310e533b78302ef67665ad0297bd96b031` | `87366bc2d4568c943d420ca277dc079a16451570` |

The paired build runs under the existing loopback authority. The separate build gate enables fixed fixture sign-in, the frozen D03 client, generated structural validators and the B04 session generation fence. Browser requests carry the HttpOnly session cookie and applicable CSRF and revision proofs. Fixture changes abort outstanding requests and evict private queries. Stable command keys are scoped to the identity, wallet and input revision. Browser storage contains command identifiers and the last opened run ID. [Paired setup and browser harness](../../../db/README.md#paired-tradeastra-browser-demo)

Alpha Lab uses the discovered CR-01 version and exact synthetic fixture, renders replay progress and the server's equity, drawdown, net P&L, fees and fills. Automation Studio validates a preview, confirms a stopped PAPER deployment and exposes separately authorized lifecycle changes. Each forward batch requires its own gap acknowledgement. Command Center, Portfolio Intelligence, Risk Guardian, Profit Manager and Flight Recorder consume scoped server projections. Valuation and protection freshness are visible. Classic charts, header indicator controls and Expert Picks remain available in the legacy profile with their original data boundaries.

The gated demo supports one synthetic spot profile and bounded advances. Portfolio and protection are account-scoped. It uses B11-A's read projections and local controls. Live streams, additional providers, strategy editing, licensed datasets, production operations and the broader competition scope remain gated. LIVE remains disabled.

An independent read-only review checked generation and cache fencing, financial labels, command retries, revision proofs and loopback static serving. Findings resolved include currency derived from contract values and instrument metadata, removing the unsupported standalone rearm control, preview expiry, account selection recovery and generic missing-asset responses. [Model metadata](../MODEL-DECISIONS.md)


## Executed checks

- Chromium against disposable PostgreSQL passed the signed-in replay and restart, duplicate-click suppression, stopped PAPER confirmation, simulated entry, entry pause, protective sell, and inspection of fills, reserved cash and audit records. The harness verified browser Secure and HttpOnly cookie flags, SameSite=Lax, actual Origin and CSRF headers, cross-origin and missing-CSRF rejection, scope changes, discarded delayed financial responses and revoked account grants. The backend restarted with its persisted replay cursor and an admin-expired former lease. The trace allowed only the loopback origin.
- Wide and narrow Chromium layouts passed, including 390 px page overflow, keyboard navigation and theme persistence after reload. Separate synthetic legacy smoke checks exercised Classic chart header toggles and the 4H timeframe on desktop and mobile, plus Expert Picks navigation. [Alpha Lab desktop](B11-B-screenshots/alpha-desktop.png) · [Portfolio desktop](B11-B-screenshots/portfolio-desktop.png) · [Risk Guardian mobile](B11-B-screenshots/risk-mobile.png) · [Flight Recorder mobile](B11-B-screenshots/recorder-mobile.png)
- Eight frontend tests, TypeScript, legacy, B04 and B11 demo builds, generated client and validator drift checks, and secret signature scans passed. The demo build retains a Vite large-chunk warning for the generated validation and session bundle.
- Hosted frontend contract/build and Predator contract and PostgreSQL workflows passed on the application revisions. [BitbotUI CI](https://github.com/SolutioneersInfotech/BitbotUI/actions/runs/47769045426) · [Predator contract CI](https://github.com/SolutioneersInfotech/predator/actions/runs/47768579339) · [Predator PostgreSQL CI](https://github.com/SolutioneersInfotech/predator/actions/runs/47768579272)
