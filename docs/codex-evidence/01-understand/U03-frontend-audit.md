# U03 — BitbotUI frontend audit

**Repository:** `SolutioneersInfotech/BitbotUI`  
**Audited commit:** `04d08dba1c54c1d504f350f6247a55dedf2ffb9f`  
**Backend context:** Predator U02 at `c499ccb1070022f66f8c02cb88fb065fdc645c32`.  
**Scope:** read-only static review. No application source changes, production account access, secret disclosure, or trade execution. Findings are tied to source at the audited commit.

## Executive summary

BitbotUI is a Vite/React/TypeScript SPA using Wouter, TanStack Query, local component state, React contexts, Tailwind and Radix UI primitives. It provides dashboard, analysis, strategies, portfolio, expert-picks, automation and auth pages, with charting and bot management components. The visible feature set mixes backend-backed data with hardcoded sample data and environment-specific API calls.

**P0:** no definite frontend P0 found by static review. Frontend access checks are UX only. U02 identified an unauthenticated backend test-order route, so the UI must not be treated as an authorization boundary.

**P1:** JWT is kept in `localStorage` and the full login response is logged (`client/src/hooks/use-auth.tsx:96-108,159-162`). Broker requests hardcode localhost and a separate production host (`client/src/components/trading/BrokerAccount.tsx:362-415`). The active-trades close call targets an endpoint absent from the U02 Predator route inventory (`active-trades.tsx:219-244`). The bot WebSocket defaults to the frontend origin and sends no authentication (`hooks/useBotWs.ts:356-369`).

**P2:** bot creation exposes strategy/Pine Script configuration the backend does not execute, the trading chart uses sample data, instrument lists are duplicated in UI, and portfolio/trade workflows call routes absent from U02. Risk policy, backtesting, paper trading and automated profit booking are not implemented as coherent user workflows.

**P3:** BitBot/Bitbot1 branding, legacy/commented duplicate code and inconsistent naming remain. No test/lint/typecheck scripts or frontend test files were found in the repository inventory.

## Architecture, routes and state

- Bootstrap and providers are in `client/src/App.tsx:1-51`. App wraps Wouter routes with QueryClient, CommodityProvider, TooltipProvider and AuthProvider.
- Routes: `/`, `/strategies`, `/analysis`, `/portfolio`, `/expert-picks`, `/Automation-page`, `/auth`, and not-found (`App.tsx:20-31`). All except auth are wrapped in `ProtectedRoute`.
- Pages: `client/src/pages/home-page.tsx`, `strategies-page.tsx`, `analysis-page.tsx`, `portfolio-page.tsx`, `expert-picks-page.tsx`, `Automation-page.tsx`, `auth-page.tsx`, `not-found.tsx`.
- Trading components under `client/src/components/trading/` include dashboard, chart, active trades, trade history, BotCard, CreateBotModal, BrokerAccount, strategy list and manual trade form. Analysis components under `components/analysis/` render signal matrix, market bias, indicators, key levels, news, suggestions and summary. Chart tools live under `components/chart/`.
- State is split among TanStack Query, auth/commodity contexts, hooks and component-local state. API calls also live directly in components, so auth, URL, error and cache conventions vary.
- Environment defaults are in `client/src/config.ts:52-72`. Dev uses `http://localhost:3000/api`; lab/production defaults reference Predator Railway API and example auth domains.

## Market analysis, charts and indicators

- Analysis page orchestrates summary, signals, timeframe selection and cards (`client/src/pages/analysis-page.tsx`). Hooks `useMarketSummary.ts`, `useKeyLevels.ts`, `useIndicatorSeries.ts` request backend data. U02 confirms Predator has analysis signals, summary, key-levels and indicator-series endpoints.
- `MultiTimeframeSignalMatrix.tsx`, `MarketBiasHeroCard.tsx`, `TradeSuggestionPanel.tsx`, `IndicatorVisualCards.tsx`, `KeyLevelsCard.tsx` and `NewsPanel.tsx` render analytical results. They should be understood as research UI, not execution validation.
- `client/src/components/chart/stratigy-chart.tsx` uses lightweight-charts and requests candle/indicator data. `TimeframeSelector.tsx` and `IndicatorToggleBar.tsx` provide chart controls.
- `client/src/components/trading/chart.tsx:208-236` includes an explicit fake sample data comment and static values with a Gold fallback. This is a verified mock-like chart in the trading UI.
- UI indicator calls meet a backend source limitation: U02 notes `predator/src/services/cryptoIndicators.ts:2243-2250` fetches Binance candles irrespective of non-crypto class. The client should not imply all selected instruments have equivalent data support.

## Bot creation, trading and portfolio

- `client/src/components/trading/CreateBotModal.tsx` implements strategy → configuration → broker → symbol wizard, RSI/custom config fields, broker and symbol selection, then submits a bot. It includes Pine Script/custom strategy affordances in the configuration portion (around lines 300-390). U02 confirms Predator schema accepts `Custom`, while `predator/src/Bot/botMapper.ts:1881-1900` always maps to RSI. This is a verified contract mismatch.
- Bot source adapter `client/src/sources/bots-source.ts:159-294` implements list/create/status/delete/trades/PnL calls with bearer headers. Backend U02 has matching routes. Frontend `Bot.status` permits `error` (`bots-source.ts:174-184`), but Predator schema only permits running/stopped/paused (`predator/src/models/BotModel.ts:57-61`).
- Broker and symbol selections are hardcoded in `CreateBotModal.tsx` and `client/src/components/trading/New-Trade .tsx:34-46`. This duplicates instrument capability data and is not a canonical multi-asset catalog.
- Manual trade UI is in `New-Trade .tsx`; active trades in `active-trades.tsx`; portfolio source/page in `sources/portfolio-source.ts` and `pages/portfolio-page.tsx`. The close mutation calls `/api/trades/:tradeId/close` (`active-trades.tsx:219-244`), and portfolio code calls `/api/portfolio`; neither route appears in U02 Predator inventory. Unless a deployment proxy/other service supplies them, those flows are stale or broken.
- U02 reports backend SL/TP is advisory/disconnected from live bot execution. The frontend has no verified deterministic risk, paper-trading or profit-booking flow. A displayed field alone does not prove enforcement.

## API integration matrix against U02

| Frontend dependency | U02 backend status | Result |
|---|---|---|
| `/api/bots` and bot status/trade/PnL routes | Present, JWT-protected | Mostly aligned. Status enum mismatch and history ownership filtering require contract checks. |
| `/api/exchange/list`, `/connect` | Present, JWT-protected | Active BrokerAccount implementation hardcodes `http://localhost:3000` (`BrokerAccount.tsx:362-399`). |
| `/api/exchange/disconnect/:id` | Not present | Disconnect request will fail against audited Predator (`BrokerAccount.tsx:404-415`). |
| `/api/commodities/indicators/...` | Present | Token read from localStorage; backend data source is not asset-neutral. |
| `/api/analysis/...` | Present | Hooks use configured API base and bearer token. |
| `/api/platform-metrics` | Present but no auth in U02 | Frontend calls unauthenticated (`hooks/usePlatformMetrics.ts:12`). |
| `/api/portfolio`, `/api/trades/:id/close` | Not found in U02 | Potentially broken unless another service or route proxy exists. |
| `/api/expert-picks` | Not found in U02 | External service/proxy or stale dependency, unknown from frontend source. |
| `/api/test/test-delta-order` | Present but unauthenticated in U02 | No normal UI dependency should reach it. Backend should gate/remove it. |
| WebSocket `/ws` | Present in U02 | Client derives URL from current page origin (`useBotWs.ts:356-369`), so cross-origin hosting needs explicit API WS URL. No auth. |
| Auth `/api/auth/login`, `/signup` | External service | Defaults use placeholder example domains (`config.ts:56-60`); deployed env config not inspected. |

Backend mount detail from U02: `predator/src/index.ts:61` mounts `tradeRoutes` at `/api`; `/api/trade/execute` is separately mounted at `/api/trade`. No `/api/portfolio`, close-trade, disconnect, or expert-picks route was found in the audited backend.

## Auth and client-side security

- `client/src/lib/protected-route.tsx:77-102` gates rendering based on a client-side `user` object. This is not authorization; every data/action API must enforce JWT ownership.
- `client/src/hooks/use-auth.tsx:99-108,159-162` writes/removes token and user in localStorage. Any same-origin script injection can read the bearer token. Safer session storage requires coordinated backend/auth design, preferably HttpOnly secure cookie/BFF where applicable.
- `use-auth.tsx:96-98` logs the full login response. If the response includes token, browser console/log forwarding can expose it.
- `BrokerAccount.tsx:381-399` submits exchange API credentials. No frontend persistence was confirmed in active flow, but fields should be masked and cleared and never logged. U02 confirms backend encryption, while also identifying master-key logging in backend bootstrap.
- Auth project ID `Bitbot1` is hardcoded in `use-auth.tsx:26`; backend routes also enforce this fixed project identifier per U02. Rebrand requires coordinated auth claim/config changes.
- WSocket connection has no token. U02 backend accepts unauthenticated subscriptions and can broadcast broadly if nobody has subscribed (`predator/src/ws/wsServer.ts:21-50,70-90`). This is a high-priority cross-user privacy issue.

## Findings by severity

| Severity | Status | Finding and evidence |
|---|---|---|
| P1 | Verified | Login response logged and bearer JWT stored in localStorage. `client/src/hooks/use-auth.tsx:96-108,159-162`. |
| P1 | Verified | Broker list/connect hardcode localhost, disconnect uses a separate production URL. `client/src/components/trading/BrokerAccount.tsx:362-415`. |
| P1 | Verified cross-repo | WebSocket origin defaults to frontend host; no authentication is sent. `client/src/hooks/useBotWs.ts:356-369`; U02 backend socket at `predator/src/ws/wsServer.ts:21-50`. |
| P1 | Verified cross-repo | Close trade calls endpoint missing from Predator route inventory. `client/src/components/trading/active-trades.tsx:219-244`; U02. |
| P2 | Verified cross-repo | Custom/Pine Script UI implies backend capability that mapper does not implement. `CreateBotModal.tsx` config section; U02 `predator/src/Bot/botMapper.ts:1881-1900`. |
| P2 | Verified | Trading chart hardcodes fake sample series and defaults to Gold. `client/src/components/trading/chart.tsx:224-236`. |
| P2 | Verified cross-repo | Portfolio and disconnect endpoints not in U02 inventory. `sources/portfolio-source.ts`; `BrokerAccount.tsx:404-415`. |
| P2 | Verified | Instrument/exchange lists duplicated in manual trade and bot forms. `New-Trade .tsx:34-46`; `CreateBotModal.tsx` symbol mapping. |
| P2 | Verified cross-repo | UI bot status union differs from backend enum. `sources/bots-source.ts:174-184`; Predator `BotModel.ts:57-61`. |
| P2 | Verified | API/auth default hosts include example domains and active components bypass config. `client/src/config.ts:56-64`; BrokerAccount above. |
| P2 | Verified cross-repo | Market-analysis UI may present empty signal as neutral despite backend fallback for insufficient candles. `MultiTimeframeSignalMatrix.tsx`; U02 `predator/src/services/signalEngine.ts:150-153`. |
| P3 | Verified | Brand still says BitBot, project ID remains Bitbot1, and package is `bitbot-frontend`. `auth-page.tsx:48`; `trading/dashboard.tsx:145`; `hooks/use-auth.tsx:26`; `package.json:2`. |
| P3 | Verified | Legacy commented duplicate implementations remain in bot/trade/broker components. `sources/bots-source.ts:70-156`; `active-trades.tsx:1-190`; BrokerAccount earlier commented block. |
| P3 | Verified | Naming inconsistencies and typo-bearing paths, including `stratigy-chart.tsx`, `stratigylist.tsx` and `/Automation-page`. `App.tsx:28`. |
| P3 | Verified | No test/lint/typecheck scripts and no test files in repository inventory. `package.json` scripts. |
| P3 | Partial static observation | Explicit ARIA labels are sparse in scan; chart accessibility, contrast, keyboard/focus need manual audit. This is not a completed assistive-technology evaluation. |

## Performance, responsiveness and error handling

- The trading chart dynamically imports Chart.js (`components/trading/chart.tsx:213-218`), and lightweight-charts is used separately. These duplicate chart stacks add maintenance/bundle complexity.
- Large dashboard and analysis components combine orchestration and presentation. TanStack Query provides caching, but query key, stale-time and invalidation conventions vary.
- `dist/` assets are checked in, so generated code can drift from `client/src` if deploys build from tracked artifacts.
- Tailwind responsive classes and a modal trigger-width measurement exist, but no viewport tests were found. Dense dashboards and chart controls warrant narrow-width, zoom and touch testing.
- Error paths vary between React Query `onError`, generic thrown errors, silent empty values and ignored WebSocket parse errors. `useBotWs.ts:378-385` gives no visible reconnect/backoff/error state.
- Radix primitives offer accessible behavior foundations; actual accessible names, tab order, keyboard flow, chart text alternatives, status announcements and contrast need manual verification.
- No automated frontend tests or build were run for this audit.

## Rebrand and multi-asset design

### Brand inventory

- Visible `BitBot` in `client/src/pages/auth-page.tsx:48` and `client/src/components/trading/dashboard.tsx:145`.
- Project identifier `Bitbot1` in `client/src/hooks/use-auth.tsx:26`, also required by backend auth project checks. Coordinate identity migration with Predator and auth provider.
- npm package name `bitbot-frontend` (`package.json:2`), route and file naming include `Automation-page` and strategy spelling errors. Search whole repository, public files, README, metadata and deployed assets before rebrand.
- Review `client/index.html` title/favicon and regenerate committed `dist/` after brand changes.

### Reusable multi-asset UI

Reuse the analysis cards, chart controls, bot list, query layer and form primitives. Replace duplicated symbol arrays with a canonical backend instrument catalog containing asset class, canonical ID, venue symbols, quote currency, tick/lot precision, contract multiplier, sessions/calendar, supported timeframes, data source/freshness, and whether data/trading is enabled. Drive selectors, chart formatting, hours and order/risk inputs from that catalog. This can extend crypto to gold, silver, oil, S&P 500 and SENSEX while displaying provider/venue limitations and session states.

## UI requirements for the target capabilities

- **Strategy selection:** versioned strategy catalog, supported assets/timeframes, parameter schemas, long/short capability, risk requirements and pre-launch validation. Hide unsupported Pine Script until backend execution exists.
- **Backtesting:** instrument(s), time range, interval, capital, fee/slippage and roll/funding assumptions; progress/cancel; equity and drawdown charts; exposure and trade ledger; repeatable config/version/data hash.
- **Paper trading:** unmistakable environment separation, independent simulated balances/orders/positions, fill assumptions and reset controls. Backend mode must guarantee no live adapter calls.
- **Profit booking:** partial target, trailing stop, break-even and exit-policy setup, with visible order state and reduce-only support where venue allows.
- **Risk:** max risk per trade, notional/leverage, portfolio concentration, daily loss/drawdown and kill switch; show server decision/reason and stale data. Backend must enforce all limits.
- **Order management:** normalized order/fill timeline, partial fills, fees, cancel/replace and reconciliation. Current screens center on trades and do not expose robust order lifecycle.

## Prioritized frontend backlog

| Priority | Work item | Acceptance intent |
|---|---|---|
| P1 | Stop logging auth response; replace localStorage token handling with coordinated safer session approach. | No token exposure in console/storage accessible to scripts; expiry behavior covered. |
| P1 | Centralize API client and remove localhost/divergent production URLs; configure explicit WebSocket API origin and auth. | Every request uses a single environment-aware client with consistent headers and errors. |
| P1 | Resolve missing portfolio, close-trade, disconnect and expert-picks contracts with backend team. | Every visible flow maps to a tested live API or is clearly unavailable. |
| P1 | Align WebSocket identity and authorization with backend; show connection/reconnect state. | User receives only authorized bot events. |
| P2 | Replace sample chart data and duplicated symbols with canonical instrument catalog. | Supported asset classes show verified data/venue/session/precision. |
| P2 | Align bot strategy selector/config with actual strategy API; add typed schemas/version. | Every enabled choice is actually executable by backend. |
| P2 | Add paper/live selector, backtest workspace, profit-booking and risk controls after backend enforcement exists. | UI mode and policies are explicit and echoed by backend. |
| P2 | Standardize stale/empty/error/loading states and add keyboard/chart accessibility. | Data failure is distinct from neutral signal; core flows are operable accessibly. |
| P3 | Add unit, API contract, component and responsive tests plus typecheck/lint CI. | Regression coverage for auth, bot, order states, data errors and breakpoints. |
| P3 | Consolidate duplicate code/chart libraries and complete brand sweep. | One implementation per feature and consistent TradeAstra naming. |

## Verification and assumptions

- **Verified:** findings refer to source at commit `04d08dba1c54c1d504f350f6247a55dedf2ffb9f`; backend comparisons use U02 commit `c499ccb1070022f66f8c02cb88fb065fdc645c32`.
- **Verified:** static chart data, localStorage token usage, route calls and visible brand strings exist in source.
- **Assumption:** missing APIs may be provided by a deployment proxy or separate service; deployment rewrites were not verified. Default frontend config points to Predator.
- **Assumption:** whether all listed assets are available in a specific environment is unknown. Static UI options do not prove provider/venue availability.
- **Limitation:** no frontend build/tests, browser walkthrough, responsive-device test or assistive-technology test was performed.
- No secrets were printed, no production account was accessed, and no trades were executed.
