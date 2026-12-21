# Database-backed OIDC onboarding (B15-A3)

This opt-in normal-runtime policy supports verified users from an explicitly approved HTTPS issuer. Default remains manual admission. No email/domain inference, browser-supplied tenant IDs, automatic migration of real data, venue enrollment or LIVE authority. New users receive private synthetic PAPER automation, not real-market eligibility, funded brokerage accounts or strategy profitability claims. The companion BACKTEST anchor exists for storage compatibility; new permissions are only `bot.manage` and `audit.read` plus existing session directory permissions. No research capability grants are fabricated.

## One-time operator setup

Use Node 24 and separately administered PostgreSQL 16 PAPER/BACKTEST databases. Apply forward migration **024** with the existing migration tooling and restricted financial/identity roles. Existing migrations/journals/accounts are preserved. API/worker startup checks connections and schema availability; it never applies migrations or enables onboarding policy itself.

Keep admin credentials, policy files and service secrets outside Git. Create distinct random 32+ character `B15_PAPER_ONBOARDING_PASSWORD` and `B15_BACKTEST_ONBOARDING_PASSWORD`. Only the API needs these restricted enrollment role credentials. Workers use existing B04 directory/identity and financial service credentials; **do not supply enrollment credentials to workers**.

From the separately authorized operator terminal with database admin credentials loaded:

```powershell
node db/scripts/provision-onboarding.mjs
$env:TA_ONBOARDING_POLICY_FILE = "$env:USERPROFILE\.tradeastra\onboarding-policy.json"
node db/scripts/configure-onboarding.mjs # validation-only dry run
$env:TA_ONBOARDING_APPROVAL = 'synthetic-paper-v1'
node db/scripts/configure-onboarding.mjs --apply
Remove-Item Env:TA_ONBOARDING_APPROVAL
```

Policy JSON has exactly `issuer`, `enabled`, `expiresAt`, `maxUsers`: use issuer `https://auth.solutioneers.in`, explicit boolean approval, an operator-chosen UTC expiry no more than 30 days ahead, and capacity between 1 and 10000. No policy is seeded or implicitly enabled. Eligibility means a cryptographically verified opaque `sub` at that exact approved issuer, within its admission window/quota. Additional business/legal eligibility must be decided before opening that issuer-wide policy. Policies are configured in both databases; a partial policy update is not cross-database atomic. Disable both policies to close enrollment, or let their expiry close it. Existing ready users remain authorized independently of the new-user enrollment window; revoke membership/mapping when access must end.

## Existing users

Existing `TA_BINDINGS` still work. Optional one-time adoption avoids retaining per-user environment configuration:

```powershell
# Load the existing approved TA_BINDINGS and operator database environment.
node --import tsx db/scripts/import-runtime-bindings.mjs # validation only
$env:TA_IMPORT_BINDINGS = 'preserve-existing'
node --import tsx db/scripts/import-runtime-bindings.mjs --apply
Remove-Item Env:TA_IMPORT_BINDINGS
```

Import verifies existing active membership, account grant, synthetic USD/netted account and anchor ownership in each database. It creates only directory rows, preserving IDs, permissions, accounts and financial facts; conflicts/revoked mappings fail closed. Ambiguous multi-tenant initial identities require explicit resolution instead of guessing. It commits separately per database; rerun safely after resolving failure. Verify both databases before removing the old environment binding. During overlap identical records are deduplicated; conflicting records reject requests/worker discovery. Do not use import to reactivate a revoked user. Existing unregistered identities cannot be silently claimed by self-service onboarding.

## Normal startup

Retain the registered OIDC client, secure HTTPS ingress and protected service configuration in [LOCAL.md](LOCAL.md):

```powershell
$env:TA_IDENTITY_STORE = 'database'
# After optional verified adoption, or for a new installation:
Remove-Item Env:TA_BINDINGS -ErrorAction SilentlyContinue
npm run build
npm start
# Separate worker terminal: same store flag and existing service config,
# but without B15_*_ONBOARDING_PASSWORD credentials:
npm run start:worker
```

The built-in verified OIDC adapter resolves `(iss, sub)` through PostgreSQL after code+PKCE/signature/claims validation. First login serializes issuer admission, reserves immutable IDs, creates only that user's tenant/member/synthetic accounts/grants/anchors and activates a durable mapping after both mode databases succeed. Login never uses admin credentials. Provisioning creates no balances or journal entries. Bot enrollment uses existing explicit virtual-capital commands and all existing risk/accounting restrictions.

PAPER preparation may commit before BACKTEST fails. Such a pending mapping is not session or worker authority. Login retries resume it idempotently; active policy is rechecked on every pending phase. Do not delete rows to recover. After activation, repeat logins/restarts reuse existing IDs/accounts. Session reads/renewals/tenant switches enforce active exact mapping/membership; locked work rechecks permissions under the mapping fence. Workers rediscover ready mappings on each bounded pass, independently of browser login. Explicit start/pause/resume/stop, eight-wallet limits, execution fencing and mode isolation remain unchanged.

Revoking membership blocks existing sessions and worker financial fences; ensure authorized protection supervision for any outstanding simulated exposure. Deleting directory rows is not a supported revocation procedure. Disable enrollment policy to stop new users; this does not revoke established accounts. Current login transactions remain process-local, so multi-replica login/sticky routing and issuer logout propagation remain separate qualification work.

## Qualification

No registered client or owner credentials are available in this task environment. Public Central Auth discovery was verified; private existing/new-user login at the real service remains owner-operated acceptance. Automated journeys use real RSA/PKCE verification with a mock issuer transport and actual disposable PostgreSQL, including new-user bot lifecycle and existing-user compatibility. This is not real-provider qualification. LIVE and autonomous Delta remain disabled.
