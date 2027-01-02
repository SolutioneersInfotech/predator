# B29 staged API composition (unwired)

The explicit `createStagedApiComposition({mode:"staged-api.1",profile,
attestation,peers})` factory accepts only the API's protected configuration
map, sanitized operator split attestation and exact eight cross-UID peer
configs. The API never reads the kernel or PAPER worker's environment. It
rejects same-UID or noncanonical socket paths, mismatched UID/group custody,
unsupported production read flags and legacy or missing database credentials.
The protected configuration attestation does not establish actual privileges;
each dedicated role adapter performs its existing native ACL readiness checks.

The returned Express app does not listen, start any service, register a
production entrypoint or attach streaming. Mounting and external ingress are
future controlled work. The staged app itself enforces the existing loopback
HTTPS proxy/Host policy, no-store, browser origin, cookies, session and CSRF.
It uses existing reviewed session/profile/workspace-identity, futures,
continuous PAPER, research/Expert Picks, notifications, strategy and replay
routers through dedicated roles. All eight TESTNET operations go through
their fixed request-bound mTLS HTTP adapter. No local TESTNET key/store,
provider, shared credential fallback or generic operation forwarding is used.

The health check reports only staged database role readiness and transport
peer TLS pin/custody verification. TLS 1.3 client-side handshake alone does
not establish that the server accepted the client identity; real current
session RPC replies require the existing authenticated transport and
session fences. No probe frame, session token or provider request is sent.
A failed probe or role check closes admission until a successful recheck.
No claim about execution, scanner, broker, worker, live or physical owner
health is made. The owner must drain the external listener before close;
this factory owns only its routers and data/identity pools.

Explicit remaining gaps:
- PAPER forward demo pump is unavailable (the API does not own the worker).
- Market/provider brokerage connection routes, Ask Astra and WebSocket/
  snapshot delivery are unavailable, not legacy fallbacks. Production read
  flags must remain disabled for this staged slice. Workspace credentials
  save/delete are not accepted, but workspace identity operations remain.
- The separate actual PG16 fixture uses real disposable cookie/session and
  role storage plus mocked private kernel replies; fixture assembly reports
  `fixture_unverified`, never a pinned transport claim. Existing hosted cross-UID
  fixture separately probes all eight real TLS endpoint pins without frames;
  it is not a complete split production acceptance.
- External OIDC verified discovery/issuance is only constructed by the
  explicit public factory; no external account or provider was used during
  synthetic rehearsal. Production cutover, operational readiness, root
  custody and full route parity remain unverified.

### Staged scoped WebSocket attachment

The composition may attach its bounded gateway to an explicitly supplied HTTP
server before the server starts listening. It requires the one request listener
be the exact composed app, no pre-existing upgrade listener, current readiness,
and permits only one attachment. The factory never starts a listener. Ticket
routes stay unavailable before attachment and after readiness is lost. Four
concurrent sockets are the staged ceiling; legacy defaults are unchanged.

Existing one-use, cookie-bound tickets, exact ingress/origin/protocol checks,
current session revision and per-poll account authorization remain in force.
Only the current canonical PAPER account can watch. PAPER committed and own
notification invalidations use the scoped API data roles. TESTNET invalidations
send the existing `watch-watermark` read.2 operation through the narrow kernel
transport, with actual validated session and account proof; there is no legacy
watermark fallback and no token in output. Invalid digest, scope or role loss
fails closed. The market ticker/provider and legacy snapshots/pump remain
unavailable in the staged composition. This is not production activation or
proof of continuous execution. The disposable PG fixture uses a synthetic
kernel response; actual cross-UID transport evidence is separate.
