# B04-B · TradeAstra visual modernization

Branch in both repositories is `codex/build-b04b-visual-modernization`. BitbotUI started at `91d78c68b321a981b8c1c071b5eb350477592503` and Predator at `24c930693c76089d01bf7d85877dde2f47b03c9a`. The visual design is provisional pending owner approval.

## Implementation

- The Astra Terminal shell provides a persistent workspace rail, keyboard-accessible mobile navigation, a skip link, and dark and light themes. The theme preference is shared across application profiles. The profiles keep separate auth, query and transport lifecycles.
- Command Center shows market selection, Classic chart and technical indicators. Account panels show unavailable states where the feed is restricted. Existing Portfolio and Automation URLs remain reachable with explicit availability messages.
- Expert Picks retains its own WORKSPACE item and routes to Classic analysis. Pick confidence is heuristic and returns are hypothetical. Strategy and account views drop unsupported performance claims and missing-value zeroes.
- Classic retains Lightweight Charts, timeframe selection, SMA, EMA, Bollinger Bands, MACD, RSI, ADX and ATR. Header controls wrap, indicate their state and work with the keyboard. Route and chart chunks load on demand.
- The gated profile uses the B04-A generated client for the PAPER account workspace. Other routes show a capability restriction. The legacy issuer and contracts stay pinned. External execution and LIVE remain disabled.

## Local reproduction

Install BitbotUI dependencies with Node 24.22.3 and `npm ci --ignore-scripts --no-audit`. Run the normal and gated builds into disposable directories.

```sh
VITE_API_BASE_URL=/api npm run build -- --outDir /tmp/tradeastra-legacy
VITE_API_BASE_URL=/api VITE_B04_SESSION_API=1 npm run build -- --outDir /tmp/tradeastra-session
node --test tests/*.test.mjs
npm exec -- tsc --noEmit
```

The [offline capture harness](B04-B-visuals/capture.py) uses Chromium and Python Playwright 1.62.0. It intercepts requests and uses synthetic candles, pick and account data without contacting external services. Run it from any directory with the evidence path.

```sh
python path/to/B04-B-visuals/capture.py after /tmp/tradeastra-legacy /tmp/tradeastra-captures
python path/to/B04-B-visuals/capture.py session /tmp/tradeastra-session /tmp/tradeastra-captures
```

For the baseline, build BitbotUI at the starting SHA with the same `VITE_API_BASE_URL` and run the harness with `before` in place of `after`.

## Visual evidence

| View | Before | After |
|---|---|---|
| Command Center desktop | [Baseline](B04-B-visuals/before-desktop.png) | [Dark](B04-B-visuals/after-desktop.png) · [Light](B04-B-visuals/after-light.png) |
| Command Center mobile | [Baseline](B04-B-visuals/before-mobile.png) | [Dark](B04-B-visuals/after-mobile.png) |
| Classic analysis | | [Desktop](B04-B-visuals/after-classic.png) · [Mobile](B04-B-visuals/after-classic-mobile.png) |
| Expert Picks | | [Mobile](B04-B-visuals/after-expert-picks.png) |
| PAPER session workspace | | [Desktop](B04-B-visuals/session-desktop.png) · [Mobile](B04-B-visuals/session-mobile.png) |

## Verification

BitbotUI branch head is `ac330586701b85d2e9cec76517645258bbdd297d`. Seven frontend tests, typecheck, both builds, generated-client and validator drift checks, build-output secret scans and patch whitespace checks passed. Hosted Contract foundation passed on that head. [GitHub Actions](https://github.com/SolutioneersInfotech/BitbotUI/actions/runs/47536253916)

Offline Chromium checks passed at 1440 × 960 and 390 × 844. The harness exercised theme persistence, keyboard navigation, Escape and focus restoration, Expert Picks chart navigation, all seven Classic indicator switches, a timeframe request change, and explicit Portfolio and Automation restrictions. It verified selection of a synthetic PAPER account, scoped capability discovery and the gated Expert Picks deep link. The browser builds match the final whitespace-only commit byte for byte.

Vite reports 154.10 kB for the modernized legacy workspace chunk versus 539.55 kB at baseline. The Classic chart is separately loaded at 177.49 kB. The entry chunk moved from 174.26 kB to 174.76 kB. These are uncompressed build sizes for comparable fixture builds. Browser latency and runtime capacity remain unmeasured.

The owner visual review, private screen migration and issuer integration remain open. R06 and R18 are partial. R01/R02 operational containment remains open. Production activation remains gated.
