# Protected Base spot source operator runbook

**No seeded source, licensure grant, quality, credentials, user broker connection, orders, or bot changes.** This independent Base WETH/native-USDC spot pool uses finalized hourly swap-average observations and sampled hash evidence, not ETH/USD derivatives. Default flag is off. Run only from the exact deployed reviewed release including migrations 048/049 and this operator script.

## 1. Review evidence before a source grant

Use actual [PublicNode published terms](https://publicnode.com/terms), [Base public endpoint](https://base.publicnode.com/), [Uniswap Base deployments](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-base-deployments) and [Circle native USDC addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses). Published terms permit automated production indexing and chain data display in one's own app, not standalone resale, unlimited request quota, permanent post-revocation retention or an SLA. Verify scope, exact token addresses, fee-500 pool, current pinned mapping/decimals and prospective finalized identity. Require sample consistency and conservative bounded pilot capacity. Do not invent operator approval, source quality or proof; a hash by itself does not establish rights.

Keep eight actual JSON evidence files and source manifest in one root-owned mode 0700 directory with mode 0600 regular non-symlink files (approved private transfer only, never GitHub or app/service logs). Each evidence ref is `{file:"<basename>.json",sha256:"<actual file digest>"}`. Common review fields: type, sourceIdentity, reviewedAt UTC ms, approved:true, reviewer and concrete rationale. Exact legal and technical scopes must be reviewed, not automatically generated from arbitrary booleans.

- `terms` type base-publicnode-terms-review.1: endpoint base-publicnode-keyless.1, publicTermsUrl https://publicnode.com/terms, automatedRead, derivedDisplay, internalRetention, authenticatedAudience, revocationAndExpiryCleanup and zeroProviderQuotaClaim true. Actual limitations and retention/purge rationale.
- `token` type base-token-provenance-review.1: chainId 8453, exact pool 0xd0b53d9277642d899df5c87a3966a349a798f224, base WETH/18, quote USDC/6, official references and measured mapping; file digest becomes proof.tokenProvenanceHash.
- `phaseA` exact type base-current-proof-observation.1 and actual observation. `phaseB` exact type base-finality-proof.1, finalized, confirmedAt, finalityEvidenceHash. Full manifest proof pool-prospective.1 must bind both and actual token digest.
- `sample1024`, `sample4096`: exact type base-log-split-consistency.1, chainId, pool, endpoint, first/last/finalized/sampled interior headers (number/hash/parentHash/timestamp), observedAt, swapCount, leftCount, rightCount, splitAt, distinctLoggedBlocks, normalizedDigest, splitDigest, normalizedBytes, responseBytes, halfResponseBytes (2 sizes), successfulCalls, callsMs array, noRetries:true. Exactly six successful calls for 1024 and seven for 4096 (including the required whole and disjoint split and actual header evidence); finalized head cannot regress from Phase B and equal-height facts must match; observation cannot precede confirmation. Each actual nonempty sample is post-proof, finalized contiguous same UTC hour, 1024/4096 blocks, <1000 logs, ≤1MiB responses, whole/disjoint split equality and consistent Base 200ms slot phase. Sampled hash checks do not independently prove every log.
- `capacity` type base-hour-capacity-review.1: actual sample1024Hash/sample4096Hash, dailyCap 2700–3000, rollingFiveMinuteCap 142 (internal caps), mockHoursCovered:30, mockElapsedHours:24, mockRequestsIncludingHeadAnd429:2251, mockPeakFiveMinutes:71, noProviderQuotaClaim, actualDensityRiskReviewed, pauseOnCapacityFailure true. Mock and narrow real samples do not establish sustainable future capacity or guaranteed allocation.
- `qualification` type base-hour-range-review.1: exact sample digests, trustedRpcCompletenessSemantics, noIndependentEveryLogProof, noSlaClaim true. Review documented log semantics and actual tested bounds, not a contract guarantee.

Actual 2026-12-31 evidence: Phase A block77598618 observation digest `002ab24766d89fe0787c9778f2333d81ba2aa5431cfa05fca490a032f5656476`; Phase B confirmed finalized digest `1a036c3b8197935c2bb532ab89eb03e2d509eb08606945acdcc47bbd7d04ae41`. 1024 sample 77600742–77601765, 32 real logs (10+22), 29 distinct blocks, six successful calls, normalized digest `43581256a0388d6d19c7effba35b5dbe614ffc8db559636a34b83221067f1af8`, response 29,646 B. 4096 sample 77598619–77602714, 90 logs (45+45), 82 distinct, seven successful no-retry calls, normalized digest `fee32fbd7b3945433eccce344d72799ae0933c060ab35a67c50ad98cb280a01e`, response 83,294 B. Exact headers/receipts in actual protected review bundle. Narrow measured pilot only, not supported 192h coverage, SLA or quality.

## 2. Source dry run and exact apply

Manifest exact keys: version tradeastra-spot-operator.1, action install-source, fresh sourceId UUID, identity 917ffcbec0424fe891c81c0430dbf13d0b264bf6ce506256f205ebe6453102f0, reviewedAt UTC ms same as actual review files and less than 24h old, validUntil UTC ms, dailyCap, full confirmed proof, eight evidence refs keyed as above. Earliest eligible full UTC hour strictly after review **must be future at apply**; source expiry must allow ≥193h from that hour, ≤30d from review. If review hour passes, re-review actual still-fresh evidence and generate new exact evidence hashes/manifest with new future aligned start; do not backdate or invent continuity. No historical fallback.

Use existing root administrator/current release and release lock. Script reads the existing root-only deploy password internally, never prints it. Verifies exact DB migrations/owner and restricted worker inability to grant scope, fingerprints actual cluster, dry run read-only transaction. Example:

```bash
sudo flock -n /run/tradeastra-release.lock env \
  TA_SPOT_OPERATOR_PROFILE=gcp-loopback \
  TA_SPOT_OPERATOR_MANIFEST=/etc/tradeastra/spot-review/install-source.json \
  node /opt/tradeastra/current/db/scripts/configure-onchain-spot.mjs
```

Compare manifest SHA, source ID, identity, future start, cap, expiry, cluster fingerprint; exact existing grant absent. Review and approve the returned exact approvalDigest, then repeat command with:

```bash
sudo flock -n /run/tradeastra-release.lock env \
  TA_SPOT_OPERATOR_PROFILE=gcp-loopback \
  TA_SPOT_OPERATOR_MANIFEST=/etc/tradeastra/spot-review/install-source.json \
  TA_SPOT_OPERATOR_APPROVAL='<exact reviewed approvalDigest>' \
  node /opt/tradeastra/current/db/scripts/configure-onchain-spot.mjs --apply
```

The CLI recognizes the symlinked active release entry point under Node 24. An empty successful stdout is not a valid operator receipt; require its sanitized JSON result before relying on a dry run or apply.

Serializable apply shares claim advisory fence, rechecks scope/state/expiry/budget, installs only immutable source at exact prospective anchor and returns sourceTermsDigest. Ambiguous command receipt: inspect exact UUID, do not create replacement or retry blindly. Nothing changes broker or user permissions.

## 3. Runtime and quality

Use separately approved safe GCP release/config rollout for shared protected runtime.env flag TA_ONCHAIN_SPOT_PICKS=1 after qualified source and correct deployed release; verify API and worker effective flag including role/API/worker overrides and doctor, no credentials printed. GCP-CD.md requires reviewed safe service window for changed worker env. **Never bypass safeguards, stop user bots, or directly restart services in this command.** If safe environment rollout unavailable, leave flag off and report blocker. LIVE remains disabled.

Use same read-only command with inspect manifest exact {version,action:"inspect",sourceId,identity}. It returns sanitized cluster/source digest, nextBlock, lastSuccess, openHour, actual lastSealedCut, rolling cap counts, current cut, complete/missing/unscanned coverage, existing quality ID, min traded count/quote volume/max hourly range metrics, exact windowProof only for 192 actual complete traded hours. No raw bars. Verify monotonic cursor and cut, truthful sampled-mode API/browser warmed state, no fabricated data. 429/403 backoff and sustained lag or invalid source review require pause/revoke; no alternate host or cap increase. Earliest mature window 8 days of complete traded hours, possibly longer.

Once actual 192 current hours exist, independently review source liquidity/manipulation/provenance and defensible thresholds (never lower for forced result). Actual evidence type base-spot-quality-review.1 with common fields, cut/windowProof/thresholds, liquidityAndManipulationReviewed:true, noExecutionOrConfidenceClaim:true. Manifest common version/action review-quality/sourceId/identity, exact sourceTermsDigest, new qualityId UUID, previousQualityId null or actual current policy UUID, reviewedAt UTC ms, validUntil ≤24h of review and ≤source expiration, windowProof, cut, thresholds {minTradesPerHour positive integer, minQuoteVolume/maxHourlyRangeRatio positive decimal strings}, evidence:{quality:<ref>}. Dry run reports exact qualifiedHours (may be <192); separate approved apply rechecks exact cut/window, prior policy, source health and ID, revokes prior policy and inserts verified new reviewed policy. Renew daily on actual current review; otherwise old observations suppressed. No confidence/TP/SL/leverage or unsupported spot history claims.

## 4. Expiry/revocation

Manifest common version/action revoke-source/sourceId/identity, exact sourceTermsDigest, reason expired (actual expiry), rights-changed, capacity-unsustainable, identity-changed or operator-revoked. Same read-only dry run and separate digest apply. Atomic revoke/disable source and quality, lease fences, verify bars/partial/cache purge even if feature off, trigger clears candidate. Shared rolling request ledger prunes only entries >24h, never resets active quotas across source revision. Preserve minimal immutable review receipts only as actually allowed. Expired/revoked board omits source and observation. Adjust flags only through approved release. Immutable source lifetime renewal requires separate new proof/grant and current implementation resets warmup; formally reviewed same-source successor continuity is future work, not silent rights extension.

### Scanner diagnostics

The worker journal emits two adjacent static lines, `onchain_spot_failure stage=<fixed-category>` then `onchain_spot_failure category=<fixed-category>`, for failed passes. Both are literal containment-safe messages. Categories distinguish grant/cursor checks, initial finalized head, exact hour-slice phases (boundary, logs, validation, metadata, finality), durable advancement and storage, including provider rate limit/access denial, response bound/invalid and transport availability. No raw exception, data, provider response, identifiers, hashes or secrets are logged. A closed/unavailable release admission gate is a planned defer, not a source failure. Existing quotas, retries/cooldowns and fail-closed qualification are unchanged; use the sanitized category and durable status together, never infer provider guarantees.

A failed `advance_*` phase distinguishes grant/cursor, receipt, adjacent predecessor/boundary, monotonic finality, observed and cumulative 200ms slot phase, metadata versus the second finalized head, partial/hour boundary and aggregate validation. `finalized_head_regression` rejects the already-budgeted preliminary tip before reading a full slice if it is lower than the persisted accepted finality; `slice_finality_floor` does the same after reading an independently sampled slice finalized head (including time and same-height header facts). Existing no-new-block defer, exact monotonic validation, backoff and no-retry rules remain. The final adapter checks also distinguish `end_header_recheck` (end header equality), `finalized_after_recheck` (second finalized head monotonicity/clock), `checked_slot_phase` (one common observed phase), `final_authorization` (last guard and source rights) and `slice_validation` (receipt and complete evidence). These are the same checks, with no extra provider reads. This mechanism identifies observed failure classes; it does not establish a live root cause without actual journal evidence.
