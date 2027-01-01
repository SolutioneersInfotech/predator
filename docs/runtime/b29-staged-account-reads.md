# B29 staged account reads

The existing PAPER portfolio route is already provided by the dedicated
paperOperator lane: it reads the exact scoped projection via the existing
fixed b11_read operation. The staged API now also rechecks the current
session after the read and before disclosure. No session transaction is
held across the projection read. The active runtime is unchanged.

TESTNET broker/performance/sync-health already route through the fixed
private read protocol; testnet.changed only provides a token-bound
watermark, not a private feed. No private stream ingestion, new venue
request, role, credential, or worker coupling is introduced.

The legacy risk.decision POST /snapshots and GET /snapshots/:id need an
atomic scoped RiskStreamSource. Active runtime does not register such
a source; the staged 503 remains explicit. Neither a watermark nor a
portfolio result synthesizes a risk decision snapshot. Market tickers
and unsupported private stream sources remain uncomposed.
