# B30 • Ask Astra

The standard client opens a read-only workspace assistant. Deploy the API before the client that pins this contract. No migration, new worker, extra market-data grants or exchange configuration is required. Roll back the client first if removing the route.

## Data boundary

POST /api/v1/copilot/ask accepts an AstraQuestion (up to 400 characters), uses the standard authenticated same-origin session and CSRF checks, and returns a private, no-store AstraAnswer. Only the previous topic can be carried as conversation context. The service neither records a transcript nor uses the message as a command, SQL, URL or provider prompt. Keep request bodies out of logs and tracing. Never enter credentials in chat.

The guide covers broker setup. Account answers require account.read, audit.read and bot.manage. The server resolves tenant and member from the active session, revalidates it under the existing authority fence and never accepts a caller-specified user. PAPER uses the authorized virtual account, synthetic provider and committed projection. Delta India TESTNET uses that member's verified broker binding, generation, snapshot and change watermark. A changed or unverified snapshot or one at least 15 seconds old produces an availability message. Chat never refreshes the exchange. Other connected providers receive setup guidance only.

## Acceptance questions

| Try asking | Evidence or boundary |
| --- | --- |
| How is my portfolio performing? | Synthetic bot valuations or TESTNET open-position P&L by currency. No inferred lifetime return. |
| Which bots are running? | Matching active bot projections. |
| Which bots need attention? | Recorded warnings, reconciliation and lifecycle signals. |
| Why did my BTCUSD order fail? | Most recent recognized order event and current warning. An uncertain submission remains uncertain. |
| Why is Archive disabled? | Existing TESTNET retirement reasons and eligibility. |
| Why is my bot in reconciliation? | Existing journal and inventory blockers. |
| How much margin is blocked? | TESTNET wallets by asset. A legacy zero sentinel can also mean unreported. |
| Show my open positions | Signed contracts or simulated lots. Try “What about ETHUSD?” next. |
| What happened since my last login? | Latest recognized events in the recent TESTNET journal only. There is no previous-login baseline. |
| How do I connect a broker? | Navigation to Integrations. |

Check that stale snapshots, revoked sessions, mismatched PAPER accounts and attempts to submit orders never produce a trade or a fresh-looking account answer. No investment recommendations or order actions are exposed. Results are capped at 12 rows. TESTNET bot and performance reviews support up to 32 active bots. Admission permits 15 asks per tenant member per minute, one in flight per member and two total. Memory mode is for one API process only. Before scaling out, configure every replica with CACHE_PROVIDER=redis and the same protected REDIS_URL even if Gemini is off. Redis coordinates both limits. Owner-checked slots expire after 30 seconds without renewal. Busy requests return 429. If coordination fails the assistant returns 503 and never falls back to local limits. Restrict untrusted traffic at ingress as usual.

## Optional AI topic matching

Common questions work locally with the existing memory cache and no API key. For approved workspaces only, configure the protected API environment with the following settings. No frontend secrets are required.

| Variable | Setting |
| --- | --- |
| CACHE_PROVIDER | redis for shared AI accounting. Keep the existing memory setting for local routing only. |
| REDIS_URL | Existing protected Redis connection, TLS required off loopback. Use a non-evicting quota store. |
| TA_ASTRA_MODEL | Approved Gemini model supporting text/x.enum output |
| TA_ASTRA_GEMINI_KEY | Dedicated server-side Gemini credential |
| TA_ASTRA_AI_TENANTS | Comma-separated tenant UUIDs without spaces |
| TA_ASTRA_AI_PER_HOUR | Integer 1–60 applied separately per tenant and globally for Astra, default 0 |

With user opt-in, only unclear account questions with matching words may invoke the provider. Only words from a fixed dictionary in dictionary order leave the service. No transcript, amounts, symbols, user identifiers or workspace evidence are included. Matching transmits topic information and can incur costs. Provider output must match a permitted topic. When admission is healthy, AI budget failures, model timeouts and invalid outputs return local help. No AI request runs under a session transaction. Disable by removing the key or setting the budget to zero and restarting the API through normal maintenance.

Verify provider availability and quota policy separately before enabling. Automated checks use mock responses. No model call is required for normal operation.
