# B15-A3 Local developer startup

## Scope

Add safe runtime startup diagnostics, a read-only `npm run doctor`, interactive/idempotent `npm run setup:local`, protected developer configuration, and a supervisor for the loopback API and synthetic PAPER worker. Keep verified OIDC identity bindings explicit; do not synthesize issuer subjects or use fixture identities.

## Verification

- `npm exec --yes --package=node@24 -- npm run build` — passed on Windows with Node 24.24.0.
- `npm exec --yes --package=node@24 -- npm test` — passed, 164 tests.
- Focused Windows diagnostic and containment tests — passed, 13 tests.
- `npm run doctor` — correctly reported the missing protected local configuration without printing environment values or changing databases.
- `npm run dev` — correctly refused startup while protected configuration was absent and directed the developer to `npm run setup:local`.
- Full successful API/worker startup requires the developer's owner-registered OIDC client and exact issuer-verified `sub`; these were intentionally not fabricated for verification.

## Local procedure

Run `npm run setup:local` once from an interactive terminal, approve the exact owner-verified issuer subject and synthetic local account provisioning, then use `npm run doctor` and `npm run dev`. Existing shared PostgreSQL clusters are rejected; use the dedicated Docker PostgreSQL option or a compatible dedicated local PostgreSQL 16 cluster. The setup writes only the protected OS-level developer config and preserves existing database rows.

## Change record

Commit SHA: pending.
