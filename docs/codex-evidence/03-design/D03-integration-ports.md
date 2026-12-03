# D03 · Integration ports v1

These interfaces live on the application side of the hexagonal boundary. Bind an adapter to each capability at the mode-specific composition root. D03 defines normalized inputs, outputs and failure semantics. D04 supplies official evidence per provider, product, account configuration and environment. An adapter registration alone supplies no evidence that a venue supports an order type, idempotent write or historical lookup.

## Type vocabulary and interfaces

The signatures below are design-level TypeScript. Named wire types (Scope, ChartContext, Bar, Instrument, Account, Capability, OrderInput, Order, Fill, Connection, Position, Balance, Money, Provenance, Utc, Seq and Token) refer to the [versioned schema bundle](D03-contracts-v1.schema.json). The adapter accepts unit-bearing normalized values and converts at the boundary using verified contract terms. Validate results before trusting them. Internal identifiers such as AuthHandle and ClientOrderId are opaque strings. AuthHandle resolves only inside the scoped connector process.

```ts
type ProductKey = { providerId: Token; specId: string; revision: Seq };
type ReadContext = { tenantId: string; entitlementRef: Token; deadline: Utc; correlationId: string };
type BrokerContext = { scope: Scope; connectionId: string; authHandle: AuthHandle; deadline: Utc; correlationId: string };
type AuthHandle = string;
type ClientOrderId = string;
type Page<T> = { items: T[]; nextCursor?: Token };
type Failure = { code: 'unsupported'|'unauthorized'|'stale'|'rate_limited'|'unavailable'|'invalid_units'|'gap';
                 retryAfterSeconds?: number; reason: string };
type Read<T> = Promise<{ok: true; value: T} | {ok: false; error: Failure}>;
type Feed<T> = AsyncIterable<{kind:'item'; item:T; cursor:Token} | {kind:'gap'; reason:string}>;
type Mark = {instrumentId:string; specId:string; price:string; basis:'last'|'mark'|'index';
             occurredAt:Utc; provenance:Provenance};
interface Instruments {
  search(ctx: ReadContext, filter: {query?: string; market?: string; after?:Token}): Read<Page<Instrument>>;
  terms(ctx: ReadContext, key: ProductKey): Read<Instrument>;
}
interface Capabilities {
  discover(ctx: ReadContext, filter:{mode:Scope['mode']; accountId?:string; specId?:string}): Read<Page<Capability>>;
  verify(ctx: BrokerContext, key: ProductKey): Read<Capability>;
}
interface MarketData {
  bars(ctx: ReadContext, chart: ChartContext, range:{from:Utc; to:Utc; after?:Token}): Read<Page<Bar> & {provenance:Provenance}>;
  marks(ctx: ReadContext, product: ProductKey, after?:Token): Feed<Mark>;
  closedBars(ctx: ReadContext, chart:ChartContext, after?:Token): Feed<{bar:Bar; provenance:Provenance}>;
}
interface ConnectorAuth {
  bindSandbox(input:{tenantId:string; accountId:string; enrollment:Token; providerId:Token}): Read<Connection>;
  resolve(ctx: Pick<BrokerContext,'scope'|'connectionId'|'deadline'>): Read<AuthHandle>;
  revoke(ctx: BrokerContext, verifiedDrainReceipt:Token): Read<{revokedAt:Utc}>;
}
interface PrincipalAuth {
  session(cookieHandle:Token): Read<{userId:string; tenantId:string; revision:Seq; expiresAt:Utc}>;
  authorize(userId:string, scope:Scope, permission:Token): Read<{grantRevision:Seq}>;
}
interface AccountSnapshots {
  snapshot(ctx: BrokerContext): Read<{asOf:Utc; sourceCursor?:Token; balances:Balance[]; positions:Position[];
                                     openOrders: Order[]; completeness:'complete'|'partial'}>;
}
type VenueReceipt = {venueOrderId?:Token; clientId:ClientOrderId; receivedAt:Utc};
type WriteResult = {kind:'acknowledged'; receipt:VenueReceipt}
                 | {kind:'definitively_rejected'; code:Token}
                 | {kind:'unknown'; reason:Token};
type ApprovedSubmission = {intentId:string; clientId:ClientOrderId; policyRevision:Seq; reservationRefs:string[];
                           epoch:Seq; product:ProductKey; command:OrderInput};
interface OrderExecution {
  submit(ctx: BrokerContext, approved: ApprovedSubmission): Promise<WriteResult>;
  cancel(ctx: BrokerContext, input:{clientId:ClientOrderId; venueOrderId?:Token; cancelRequestId:string}): Promise<WriteResult>;
}
type ObservedOrder = {clientId?:ClientOrderId; venueOrderId:Token; state:Order['state']; cumulativeLots:Seq; observedAt:Utc};
type ObservedFill = {sourceKey:Token; venueOrderId?:Token; clientId?:ClientOrderId; specId:string;
                     side:'buy'|'sell'; leg:Token; lots:string; price:string; fees:Money[];
                     feeCompleteness:'complete'|'unknown'; occurredAt:Utc; observedAt:Utc};
interface Reconciliation {
  byClientId(ctx:BrokerContext, id:ClientOrderId): Read<{result:'found'; order:ObservedOrder}
     | {result:'no_match'|'inconclusive'; asOf:Utc}>;
  executions(ctx:BrokerContext, window:{from:Utc; to:Utc; after?:Token}): Read<Page<ObservedFill>>;
}
interface ExecutionEvents {
  listen(ctx:BrokerContext, after?:Token): Feed<{kind:'order'; value:ObservedOrder} |
    {kind:'fill'; value:ObservedFill} | {kind:'bust'; sourceKey:Token; originalSourceKey:Token; at:Utc}>;
}
```

Snapshot adapters normalize authoritative observed quantities. Calculated costs or P&L unavailable from the venue remain unavailable. Provenance must identify snapshot boundaries and completeness. Broker adapters cannot generate child allocations, booked fees, journal postings or public outbox events. Only the D02 account transaction turns an observed execution into a confirmed Fill with attribution. Unknown fees leave cost-dependent totals incomplete pending confirmation.

## Registration and invocation rules

1. The registry loads a trusted manifest with provider ID, adapter and contract revisions, port implementations, mode allowlist and declared capabilities. Reject duplicate registrations and incompatible port versions. Effective capability is the intersection of verified product facts, entitlement, account position mode, environment policy, connector health and server authorization. A withdrawn or stale verification denies new exposure.
2. Data-only registrations implement Instruments/MarketData without OrderExecution. BACKTEST reads point-in-time manifests and an injected clock. PAPER consumes forward observations with a simulation ledger. Both use a simulated execution implementation and cannot resolve connector auth or construct a venue executor. Only an approved SANDBOX worker can use ConnectorAuth and verified sandbox hosts. Discovery never allows arbitrary plugin uploads or provider URLs from a browser.
3. Strategy consumes closed bars and emits targets. Protection consumes eligible marks, fill and margin updates independently of bar close. Manual orders, bot targets and protective exits enter the same account coordinator. Only a fenced worker may resolve an approved durable intent and send it after the SQL transaction commits. Validate product tick, units, multiplier, mode, capability revision, account and original client ID. Persist the attempt before dispatch.
4. Deadline or transport loss after potential submission returns unknown. Never interpret a missing lookup as definitive rejection. Query permitted order history, executions and snapshots with stable provider scope and preserve reservations. Retry reads only within deadline/quota. A write retry needs separately verified venue semantics. Local client IDs and leases cannot guarantee external exactly-once execution.
5. Verify per-adapter conformance with synthetic registrations: data-only option appears for charts but cannot submit, mock adapter two appears in selectors without a UI change, unsupported units and hedge-leg mismatches fail closed, expired grants deny subscriptions, missing history results in UNKNOWN, and duplicate/late executions are booked once. D04 must verify protocol details, native stop behavior, provider ID scope, quotas, session/market data rights and cancel/reconcile finality before enabling individual capabilities.

Optional notifications subscribe to committed projections with per-recipient grants and retry budgets. Administration uses scoped audited application commands. Advice returns expiring candidates and provenance, has no execution or credential port, and cannot change strategy/risk policy. Optional services are outside the critical protection and accounting path.
