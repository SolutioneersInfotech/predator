# Delta India TESTNET acceptance

Use a dedicated Delta Exchange India TESTNET account, with isolated margin, no withdrawals, and no concurrent manual activity. Use a fresh testnet-only key. Keep real-money LIVE disabled. Set up PostgreSQL using the branch under review.

```powershell
npm ci
npm run setup:local
npm run doctor
npm run dev
```

Setup records the TESTNET encryption key in the protected local configuration. Keep the original key when restarting. If setup reports enrolled credentials but no key, restore the original protected file before continuing. Use the registered local OIDC client and same-origin HTTPS frontend. Authenticate with an approved tenant member that has bot management and audit permissions.

## Read-only identity diagnostic (Node 24, PowerShell)

Leave TESTNET disarmed and LIVE disabled. In the Predator checkout after installing dependencies, run the following locally. Use a dedicated India demo key with IP restrictions and no withdrawals. Do not paste credentials into the shell command, chat or logs. The hidden prompts pipe them to a short-lived process. This does not enroll credentials, connect to PostgreSQL, or place orders.

```powershell
$k = Read-Host 'Delta India TESTNET API key' -AsSecureString
$s = Read-Host 'Delta India TESTNET API secret' -AsSecureString
try {
  @{
    apiKey = ([System.Net.NetworkCredential]::new('', $k)).Password
    apiSecret = ([System.Net.NetworkCredential]::new('', $s)).Password
  } | ConvertTo-Json -Compress | node --import tsx scripts/testnet-identity.mjs
} finally {
  $k.Dispose()
  $s.Dispose()
}
```

[Delta India documentation](https://docs.delta.exchange/) withdrew API-key access to GET /v2/profile on 19 August 2026. The check signs GET /v2/users/trading_preferences and GET /v2/wallet/balances on https://cdn-ind.testnet.deltaex.org. Preferences requires authentication. Delta lists Trading permission for wallets, orders and positions, so a Read Data key alone is insufficient. Trading permission does not arm TradeAstra. The signature uses HMAC-SHA256 over GET + Unix seconds + path (empty query and body). Delta allows five seconds. For clock errors, synchronize Windows time and check latency.

Success requires result.user_id and every wallet result[].user_id to agree. Empty wallets or missing IDs block enrollment. Only share the sanitized diagnostic line. For permission errors check the demo key, permissions and IP allowlist. For identity mismatch stop and verify the dedicated account with Delta. The optional Integrations account field must be blank or the exact numeric TESTNET user ID. Success does not verify order permission or authorize execution.

## Verify the API with an authorized local client

Use the authenticated session and the schema in `contracts/futures-v1/openapi.json`. Mutations require the session CSRF header. Bot commands require a fresh UUID in `Idempotency-Key`. Enter the key and secret through a protected input and never include them in evidence.

1. Read `GET /api/v1/testnet/broker` and `GET /api/v1/testnet/bots`. Confirm the selected tenant and TESTNET environment.
2. With execution still stopped, call `POST /api/v1/testnet/broker/enroll` with `apiKey`, `apiSecret` and the dedicated `accountId`. Call `POST /api/v1/testnet/broker/refresh` with `{}`. Cross-check product terms, account, balances, open orders and positions in the Delta TESTNET dashboard.
3. Stop before arming if the account is shared, reconciliation is uncertain, or account and product qualification cannot be confirmed. Inspect the committed emergency-stop response and wait for the worker to reconcile after the scheduler lock clears. Check the exchange before declaring completion.
4. After independent review clears the release gates, create a stopped bot with `POST /api/v1/testnet/bots` using the `create` variant of `TestnetBotCommand`. Select a venue-qualified instrument, the smallest qualified position size, and explicit exposure and protection limits. Send `start` with the returned ID and revision. Let the strategy generate a signal and record the exchange order ID, fill quantities and reconciled position. Do not infer a fill from an acknowledgment.
5. Restart Predator while preserving the database and protected configuration. Confirm the same intent and exchange order are reconciled without a duplicate submission. Use `emergency_stop` for the bot, then verify zero open orders and a flat position in the exchange dashboard before disconnecting. If a response is ambiguous, check the exchange using the known client order ID. Do not place a replacement order on uncertainty.
6. Save a redacted record of observed venue order and fill IDs, timestamps, final position, and the tested commit. Only actual venue evidence qualifies this procedure.

The automated suites use synthetic data or mocked exchange responses. Real venue acceptance remains unverified. The current store uses application-level tenant/member scoping and a shared restricted database role. Independent review of the venue-account isolation and emergency-stop behavior is required before arming.

## Release fence verification on migration 027

Leave `TA_TESTNET_ARMED` unset during verification. Authenticate to the standard workspace, enroll the dedicated TESTNET account, and compare the dashboard account ID with the authenticated trading preferences and wallet user IDs. The app requires their IDs to match and treats the optional enrollment account ID as an assertion. Confirm a different authorized app scope cannot enroll the same venue identity. Disconnection retains the ownership binding and generation tombstone. Existing unverified enrollments with order history require owner reconciliation.

Only after venue evidence and approval, set `TA_TESTNET_ARMED=1` in Predator's protected local environment and restart the API and worker for the approved test. Repeat a bot command with the same UUID and body and confirm the original reply. Reuse the UUID with a changed body and confirm HTTP 409.

Emergency stop now commits a pending request immediately. Observe the worker reconcile bot-attributed orders after any execution lock clears. A prior admitted request may already be in flight and is reconciled by client order ID. An indeterminate cancellation is not blindly replayed. Confirm an unrelated order is untouched, and confirm residual exposure remains reported and holds admission until the owner reconciles it. Emergency stop does not flatten the account. Verify these outcomes in the venue dashboard before disconnecting.

The hosted suite uses mocked Delta responses. It does not establish actual venue identity, position, fill, isolated-margin, leverage or daily-loss qualification.
