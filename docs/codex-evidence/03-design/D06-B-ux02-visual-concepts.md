# D06-B · UX02 visual review

**Proposed for owner review.** The Command Center starts with account equity and reserved capital, then places one instrument chart beside the watchlist. The same scope bar carries into strategy research, bot supervision and portfolio review. Alpha Lab changes to a distinct BACKTEST wallet. The prototypes use fictional data and limited local interactions; all financial commands are unavailable.

![Proposed Command Center with a synthetic PAPER wallet](D06-B-visual-evidence/screenshots/index-desktop.png)

## Review the screens

Download and extract the [offline prototype ZIP](D06-B-visual-evidence/offline-prototype.zip), or open the [offline entry page](D06-B-visual-evidence/index.html) with its adjacent CSS, script and HTML files. A static file viewer or a loopback-only static server is sufficient. There is no application backend, login, provider connection, telemetry or trading transport. On GitHub the HTML links show source; the linked PNGs provide rendered previews. The evidence folder is separate from both application trees.

| Journey | HTML concept | Rendered desktop |
|---|---|---|
| Authentication / onboarding | [Guest entry](D06-B-visual-evidence/auth.html) | [Preview](D06-B-visual-evidence/screenshots/auth-desktop.png) |
| Command Center | [Account and market workspace](D06-B-visual-evidence/index.html) | [Preview](D06-B-visual-evidence/screenshots/index-desktop.png) |
| Markets and watchlists | [Filterable instruments](D06-B-visual-evidence/markets.html) | [Preview](D06-B-visual-evidence/screenshots/markets-desktop.png) |
| Market Intelligence | [Technical Analysis and study control](D06-B-visual-evidence/analysis.html) | [Preview](D06-B-visual-evidence/screenshots/analysis-desktop.png) |
| Strategy Marketplace | [Filter 50 candidates and expand details](D06-B-visual-evidence/strategies.html) | [Preview](D06-B-visual-evidence/screenshots/strategies-desktop.png) |
| Alpha Lab | [Historical fixture and run manifest](D06-B-visual-evidence/lab.html) | [Preview](D06-B-visual-evidence/screenshots/lab-desktop.png) |
| Automation Studio | [Bot list and detail](D06-B-visual-evidence/automation.html) | [Preview](D06-B-visual-evidence/screenshots/automation-desktop.png) |
| Create Bot | [Six-step offline walkthrough](D06-B-visual-evidence/wizard.html) | [Final review](D06-B-visual-evidence/screenshots/wizard-review-desktop.png) |
| Integrations Marketplace | [Documentary profiles and connection handoff](D06-B-visual-evidence/integrations.html) | [Preview](D06-B-visual-evidence/screenshots/integrations-desktop.png) |
| Portfolio | [Positions and simulated fills](D06-B-visual-evidence/portfolio.html) | [Preview](D06-B-visual-evidence/screenshots/portfolio-desktop.png) |
| Risk Guardian / Profit Manager | [Coverage and control semantics](D06-B-visual-evidence/risk.html) | [Preview](D06-B-visual-evidence/screenshots/risk-desktop.png) |
| Trading Flight Recorder | [Scoped synthetic timeline](D06-B-visual-evidence/recorder.html) | [Preview](D06-B-visual-evidence/screenshots/recorder-desktop.png) |
| Settings | [Display preferences](D06-B-visual-evidence/settings.html) | [Light theme](D06-B-visual-evidence/screenshots/settings-light.png) |
| Expert Picks | [Opportunity card and actions](D06-B-visual-evidence/expert-picks.html) | [Desktop](D06-B-visual-evidence/screenshots/expert-picks-desktop.png) · [Mobile](D06-B-visual-evidence/screenshots/expert-picks-mobile.png) |
| Notifications | [Scoped pick inbox](D06-B-visual-evidence/notifications.html) | [Preview](D06-B-visual-evidence/screenshots/notifications-desktop.png) |

The simplified chart plate illustrates layout, grid contrast, price, a local SMA and a separately labelled RSI pane. It does not exercise the production Classic renderer or implement an Astra renderer. See [the preserved controls and comparison harness](D06-B-chart-preservation-and-ab-testing.md). In the fixture, 0.040 BTC at 61,980 USD costs 2,479.20 USD. With starting cash 12,000 USD, zero modeled fees, a separate 500 USD hold and a 62,480 USD mark, available cash is 9,020.80 USD and equity is 12,020 USD. The synthetic ledger illustration in Alpha Lab belongs to a separate private replay wallet. It supplies no evidence of strategy profitability. Documentary broker names come from D05; no external profile is qualified.

## Layout and interaction checks

Headless Chromium rendered the rebuilt legacy application in four offline baseline states. For the proposal it rendered the original 14 HTML pages at 1440×980, 820×1080, 390×844, 320×800, 768×1024 and 1440×900. At these widths the check observed zero document-level horizontal overflow, uncaught JavaScript exceptions or external requests. Local-only interactions exercised rail collapse, small-screen navigation and Escape, candidate search/empty results and detail disclosure, market filtering, forward/back through the six-step preview, disabled creation, SMA visibility and the light-theme switch. The screenshot set contains 22 concept images and four legacy baseline images. [Mobile Command Center](D06-B-visual-evidence/screenshots/index-mobile.png) · [Tablet Command Center](D06-B-visual-evidence/screenshots/index-tablet.png) · [Baseline assessment](D06-B-competitive-ux-audit.md)

**Owner decisions.** Review Astra Terminal naming, mark, typography, density, palette in both themes, proposed navigation labels and chart treatment against the baseline. Confirm whether an optional Astra experiment is worth building after Classic parity coverage exists. Approval of a plate is separate from permission to change the default renderer or retire Classic. Runtime auth, snapshot/replay, accessible production widgets, performance budgets and financial workflows require the Build suites. [Screen acceptance criteria](D06-B-screen-specifications.md) · [Frontend quality gates](D06-B-frontend-testing.md)
