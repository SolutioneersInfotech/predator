# Staged narrow retirement transaction witness

No runtime entrypoint or listener is enabled by this slice. It is a prerequisite
for a separately reviewed physically owned kernel process.

- The dedicated store is constructed with an explicit `retirementAttestation:
  "narrow"` setting; providing any legacy API environment with that option fails.
  The existing legacy store and dispatcher call shapes remain unchanged.
- The retirement dispatcher reuses the existing read-only GET preparation
  and optimistic receipt lookup outside the narrow session's locked transaction.
  On its final fence, the dedicated attester owns exactly one current-session
  transaction; the dispatcher never nests another identity transaction.
- The one-use witness is held only during that callback and is bound to the
  authenticated tenant/member, canonical bot and idempotency IDs, unchanged
  revision/generation and explicit confirmation. The real store invokes it
  only within the existing target command transaction, with that transaction's
  PostgreSQL xid8 and complete proof. The attester writes a separate privileged
  digest receipt; existing retirement SQL checks the exact target xid8/proof
  and in-progress command receipt. A rolled back target transaction cannot
  reuse the orphan digest on another xid8. Explicit same-key replay needs no
  additional witness nor provider read; post-commit authority/response loss
  remains outcome unknown and uses the existing exact replay path.
- The scoped session, attestation and TESTNET kernel credentials are distinct.
  The fixture verifies actual restricted roles and schema050, no new role is
  provisioned outside that disposable cluster. Old identity is used only as
  the disposable session issuer fixture; kernel neither receives its password
  nor uses it for attestation.

The independent owner/role configuration projection, authoritative host
custody receipt, all eight listeners together with bounded admission/drain,
API/PAPER process separation and actual deployed readiness remain open.
No market/order provider calls, production migration or privilege changes.
