# B15-A3 Local developer startup

## Scope

Add safe runtime startup diagnostics, a read-only `npm run doctor`, interactive/idempotent `npm run setup:local`, protected developer configuration, and a supervisor for the loopback API and synthetic PAPER worker. Keep verified OIDC identity bindings explicit; do not synthesize issuer subjects or use fixture identities.

## Verification

- `npm exec --yes --package=node@24 -- npm run build` — passed on Windows with Node 24.24.0.
- `npm exec --yes --package=node@24 -- npm test` — passed on Windows, 166 tests including JSON dotenv and protected config reload regression cases.
- The prior `JSON.stringify` dotenv wrapper was reproduced: dotenv removes outer quotes but leaves escaped JSON quotes, making `TA_BINDINGS` invalid JSON. New single-quoted serialization escapes apostrophes and backslashes, and legacy values are decoded only after an exact reverse-round-trip check.
- The existing protected Windows configuration was repaired in place. All 26 settings, including 14 password fields and the exact identity binding, were asserted unchanged; only serialization changed. PostgreSQL data and volumes were not modified beyond setup's idempotent provisioning/migration steps.
- On the existing loopback PostgreSQL instance at port 55539, `npm run setup:local` completed, `npm run doctor` passed every database, binding and OIDC check, and `npm run dev` started both API and worker. `/health` returned HTTP 200 with `live:false`; Ctrl+C stopped both children.

## Local procedure

Run `npm run setup:local` once from an interactive terminal, approve the exact owner-verified issuer subject and synthetic local account provisioning, then use `npm run doctor` and `npm run dev`. Existing shared PostgreSQL clusters are rejected; use the dedicated Docker PostgreSQL option or a compatible dedicated local PostgreSQL 16 cluster. The setup writes only the protected OS-level developer config and preserves existing database rows.

## Follow-up

This follow-up repairs the Windows dotenv serialization failure in the B15-A3 setup workflow.
