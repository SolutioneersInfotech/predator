# TESTNET lifecycle reconciliation (issue #104, first slice)

No new database tables, grants, broker configuration or venue mutations. The
existing stop state is **not** proof of a flat broker. A fresh verified account
snapshot and durable local journal must support the next lifecycle transition.
This is scoped to the existing authenticated tenant/member's Delta India
TESTNET account, never LIVE.

- **Start** is a never-used stopped configuration, with no open inventory,
  working order, unresolved intent, pending stop, same-product active peer,
  quarantine, deployment hold, halted daily risk or unverified account.
- **Raw snapshot prerequisite.** The existing private GET refresh must record
  the new internal, versioned observation marker, bound to the verified wallet
  owner, exact timestamp, complete paged raw order/fill identities, position
  identities and digest of the mapped rows. Noncanonical product IDs (including
  leading-zero aliases), contradictory product symbols/nested IDs, explicit
  mismatched user IDs or an unmarked legacy projection are not ownership proof.
  Canonical inactive/unknown-catalogue product IDs remain valid, rather than
  being confused with the selected bot. Ordinary background refreshes keep
  the existing incremental fill cursor even during rollout. A user-requested
  broker refresh may attempt a bounded complete window after the ordinary
  snapshot succeeds; timeout, overflow, conflicting or incomplete history
  leaves the ordinary healthy snapshot intact, but cannot prove historical
  ownership. Retained legacy display fills not confirmed in that window
  cannot establish historical ownership. No extra broker request is launched
  by lifecycle preview, confirmation, or ordinary background polling.
- **Resume** is an explicit decision for a previously-used stopped or paused
  bot. Get `/api/v1/testnet/bots/resume-preview?id=<bot UUID>` with a valid
  current session and CSRF header. The result includes exact revision, account
  generation, snapshot observation time, venue position lots, *locally
  recorded* net lots, working-order count, eligibility, blockers and a proof
  only for an eligible historical bot. Nullable fields mean unavailable,
  never zero. Neither this GET nor confirmation refreshes the broker or sends
  venue commands. If stale, use the existing authorized account refresh flow.
- **Explicit confirmation**: POST existing `/api/v1/testnet/bots` with
  `{action:"resume",id,revision,reconciliationProof:preview.proof}`, normal
  CSRF and unique idempotency key. The server re-evaluates from committed data
  under the canonical venue lock and verifies a session-bound MAC covering
  the original revision, account/venue/generation, verified snapshot, journal,
  and account watermark. A stale or changed preview rejects; the UI must
  reload and ask for confirmation again, not retry with a new proof silently.
  A prior idempotent successful command may return its original receipt
  only to the same verified session without applying the transition again;
  another session must obtain its own preview.
- **Attributed open inventory** is eligible only when signed position lots
  agree with confirmed local history, the venue fill history agrees with the
  bot's proved flat genesis, current-generation evidence is complete, the
  same-product peers cannot own inventory, and risk/protective thresholds are
  clear. A manual partial/full close, working or unknown order, stale snapshot,
  historical attribution mismatch, unavailable accounting, pending/halted
  risk evaluation or revoked session cannot resume. The response never
  invents realized/unrealized P&L, closes inventory, assigns manual fills to a
  bot or treats a manual close as proof of safe recovery.
- The transition atomically checks the release-admission gate and exact
  account generation, identity and verification timestamp. Existing worker
  entry, daily-risk, order ownership and emergency reconciliation gates stay
  intact. Existing pause/stop/retirement commands retain their meanings.
  Continuous protective ownership on stopped non-flat inventory is separate
  architecture #105; this change does not claim to deliver it.

Old clients without the preview proof receive a clear rejected command rather
than silent resume. Deploy the paired frontend before unrestricted use of
the new explicit Resume flow. No schema migration required.
