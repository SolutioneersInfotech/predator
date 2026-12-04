# Astra Terminal · Proposed design system

A person monitoring a bot should be able to identify the account, the price observation behind a decision and any outstanding exposure at a glance. Astra Terminal puts these facts in a persistent scope bar, a compact account strip, a primary work surface and a contextual inspector. The visual identity and both themes await owner approval. [Design tokens](D06-B-visual-evidence/design-tokens.json) · [Command Center plate](D06-B-visual-evidence/screenshots/index-desktop.png)

## Foundations

| Token or rule | Application |
|---|---|
| Canvas / surface / raised | Graphite #0B0F17, #141B26, #1C2533. Light #F3F5F8, #FFFFFF, #E9EDF4. One-pixel dividers group related observations; elevation is reserved for menus and dialogs. |
| Identity and action | Primary brand #8B7CFF; brighter lavender for small text on graphite, darker violet on light. Light-filled primary action has dark ink. One primary action per workflow stage. Current route has text, icon and leading rule. |
| Quality and risk | Positive #2DD4A0, negative #F87171, warning #FBBF24 on graphite. Use the separate light-theme variants. Pair signs and state words with color. “Acknowledged”, “partially filled”, “unknown” and “confirmed fill” must remain distinct. Disconnected feed never uses a healthy dot. |
| Typography | Prefer self-hosted Inter after license and font-file review. Prototype falls back to locally installed Arial/sans-serif. Body 14–16 px, compact tables 12–14 px, section header 17–20 px, page title 28–36 px. Use tabular numerals and right alignment for comparable numeric columns. Chart and meta labels have a text alternative. |
| Space and density | 4/8/12/16/20/24/32/48 px scale. 16 px panel gutters, 24–32 px desktop shell inset. Compact 32 px table rows or 40 px standard; larger touch affordances on coarse pointers. Do not increase card height to fill a column. Panels end after their last row. |
| Chart | Theme grid and axes independently. Faint grid has no data semantics. High-contrast ticks, text, crosshair and outline, rise/fall encoded by labels, sign and candle geometry. Overlay legend includes series name, parameters, version and units. Each pane keeps its own axis. |
| Focus and motion | Use a 3 px focus ring offset 3 px with sufficient contrast against the focused control and adjacent surface. Keep focus visible under sticky chrome. Respect OS reduced motion; avoid streaming number animations and flashing changes. |

## Components and interaction

Extend the existing Radix dialogs, tabs, selects, popovers and Tailwind spacing utilities. Keep React Query, Wouter and the existing chart library. No additional UI library is required. Maintain one semantic token registry and generate utilities/CSS variables from it during Build. The static design stylesheet is a review specimen.

| Component | Behavior and accessibility acceptance |
|---|---|
| Action button | Default, hover, keyboard focus, pressed, busy, success, failure and disabled all have distinguishable cues. Enter/Space activation once. Pending financially consequential mutations carry an operation ID and suppress repeat submission. Disabled capability has an adjacent reason. |
| Scope switch / finder | Separate tenant, account, execution mode and data provenance. Search instrument by name, product, venue and dated spec. Arrow keys navigate results, Enter chooses, Escape returns focus. Unsupported choices state the missing eligibility axis. |
| Form / validation | Visible labels, decimal units, described errors next to fields, error summary links to first invalid field. Preserve nonsecret edits on recoverable validation errors within the same scope; discard stale previews when scope, quantity, version or time changes. |
| Data table | Sticky, explicitly labelled headers where helpful; stable row keys, tabular precision, paginated server cursors. Label independent horizontal scroll regions. Mobile shows a meaningful subset plus accessible row detail. Announce page loads without reading each changed tick. |
| Dialog / drawer | Name the dialog and scope. Move focus to a neutral action, trap focus while modal, support Escape where safe, restore focus to invoking control. A dismissed confirmation has zero effect. Separate pause, cancel-open-orders and flatten, with distinct authorization and affected scope. |
| Tabs / disclosure | Roving focus, visible selected state and correctly associated panels. Preserve selected instrument and chart view across workspace navigation. Disclose rare detail without hiding risk warnings. |
| Loading and stale | Reserve real layout geometry with quiet skeletons. Stale content keeps original as-of time and source with a prominent stale label. Reveal a loading error and retry path on timeout. Revalidate identity before restoring any private content. |
| Empty / unavailable / error | “No fills yet” applies only to a successful empty page. Missing data uses a dash plus reason; a genuine zero retains precision and unit. Explain the next admissible step (select instrument, change filters, refresh, reconcile or request a grant). Never convert a failed query to an empty portfolio. |

## Financial formatting contract

Use canonical decimal strings and supplied currency, unit, sign, scale, valuation time and quality. Round for display to the instrument/currency convention with a deterministic decimal formatter. Retain full canonical precision in accessible detail/copy and never round a request using a display value. Group integer digits by user locale; explicitly label settlement currency, points, lots and quantity. Show a known zero as “0.00 USD” at that precision. A missing FX rate makes a consolidated value unavailable. Never display NaN, Infinity, negative zero or an assumed USD conversion. A change percentage needs comparable nonzero denominator and period. For example, 0/0 is “Unavailable · no opening value”; a reported zero return on a funded account is “0.00%”. Expose ledger-confirmed realized P&L separately from unrealized P&L at the indicated mark and time.

WCAG 2.2 AA is the implementation target: normal text ≥4.5:1; large text and essential non-text controls ≥3:1. Check actual compositing for every interactive state and both themes. Include keyboard, screen-reader, reflow/zoom, forced-colors, chart data tables and reduced-motion tests. Token arithmetic does not establish full conformance. [Quality gates](D06-B-frontend-testing.md)
