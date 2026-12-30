# B15-B startup and TESTNET integration status

The integration branch starts from Predator testing `20858be`. The standard supervisor can resume the existing local Compose service when the configured PostgreSQL listener is down. Doctor checks the supervisor's separate credential environments, restricted database roles, worker discovery, and issuer policy. An existing PostgreSQL instance outside the Compose profile is started by its operator. The workspace lacked the protected configuration and the expected Compose volume. No owner database was started or modified.

## BitbotUI contract handoff

| Surface | Exact current contract |
| --- | --- |
| Standard authentication | `/api/v1/session` and the existing same-origin session, Origin and CSRF contract in `contracts/v1/openapi.json`. |
| Synthetic automation | `GET /api/v1/continuous?profile=broker-selection-v1` and `POST /api/v1/continuous?profile=broker-selection-v1`. Keep PAPER mode and the pinned generated futures client. |
| TESTNET discovery and account shapes | `BrokerCatalogue`, `BrokerCommand`, and `BrokerStatus` in `contracts/futures-v1/openapi.json` describe the existing reviewer integration. Its `/api/v1/integrations` routes use fixture data. Standard runtime has no credential-backed integrations route. |
| TESTNET enrollment, bots, orders, balances, P&L and logs | No callable standard-runtime contract is available. The frontend should keep these controls unavailable until a producer exposes and tests them. |

## Exchange boundaries

Delta India documentation lists the testnet host `cdn-ind.testnet.deltaex.org` and REST routes for products, historical OHLC, balances, margined positions, fills, orders and client-order lookup. Private trade and account writes were not called. [Delta India API](https://docs.delta.exchange/)

The current owner harness supports a qualified limit buy, reconciliation, cancel when working and a confirmed reduce-only close on a dedicated account. It uses a separate sandbox database and an owner confirmation per operation. The local PostgreSQL journal now treats an intent without an observation as an unresolved obligation and rejects duplicate terminal operations before another adapter call.

The standard continuous worker still consumes synthetic PAPER events. TESTNET autonomy remains pending. The existing TESTNET journal supports one dedicated account and lacks durable bot configuration, lease/decision fencing, unattended credential enrollment, strategy-to-venue admission and reconciliation beyond a bounded fills page. The strategy runner cannot consume TESTNET data by relabelling it as synthetic. The existing owner manual acceptance commands are in [B13.2-A evidence](B13.2-A-testnet-execution.md). They establish individual venue operations. Autonomous venue acceptance, restart recovery of an armed bot and safe stop are still outstanding. LIVE stays disabled.
