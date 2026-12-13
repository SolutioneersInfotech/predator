# B14-B deployment foundation and B09 ownership recovery

Paired branch `codex/build-b14b-deployment`. Backend staging implementation 98357a8, frontend a71cb4f97305957d01bd4cfa4e1595f8753eb60d. See the [operator guide](../../../deploy/README.md) for entrypoints, Railway settings, cost assumptions and rollback.

## Replay failure and recovery

The original future-perturbation test claimed A, advanced B to the comparison cursor, and then used A's old epoch to finish its cancellation. In the focused PostgreSQL reproduction A was idle for 49,439 ms at cursor 570, epoch 1. The holder matched, lease time remaining was −19.463 seconds, and the database had zero lock waiters at the sample. The old advance failed with STALE_REPLAY_FENCE before applying the next cut. Authorized reclaim returned a higher epoch and the test passed. The lock sample describes that instant only.

Both A and B now reacquire via replayStore.claim before resuming. Coverage includes competing holder denial, old epoch rejection, a deliberately blocked claimant observed via pg_blocking_pids, cancellation and zero remaining holds, checkpoint integrity, and restarted/uninterrupted economic equality. A separate test crosses an expiry inside a transaction using a shortened disposable row lease, checks that the advance rolls back, and recovers ownership. Production SQL still grants 30 seconds. B09 fingerprint a49c542a4e35ae1e2cd149f67f312647297810c7843faf26aac13759cec2d784.

The authenticated API claims at the start of each bounded advance in src/demo/router.ts. The CLI in src/backtest/cli.ts claims per invocation and propagates a stale fence. Rerunning with the original wallet/run/bot IDs reads the durable result or resumes from its cursor. Neither caller holds A idle while comparing it with B. A single cut can still legitimately expire and roll back. The investigation required no production replay or historical migration change.

## Verification

Two isolated complete PostgreSQL suites ran in independent hosted jobs with an 18-minute bound, including delayed B progress and unchanged replay fingerprint assertions. Backend unit, typecheck, build, contract generation, secret scans and Windows supervisor checks passed. The frontend image and contract checks passed. [PostgreSQL jobs](https://github.com/SolutioneersInfotech/predator/actions/runs/49071904208) · [Backend checks](https://github.com/SolutioneersInfotech/predator/actions/runs/49071904178) · [Frontend image](https://github.com/SolutioneersInfotech/BitbotUI/actions/runs/49071786552) · [Frontend CI](https://github.com/SolutioneersInfotech/BitbotUI/actions/runs/49071786555)

Private container rehearsal exercised TLS verification, repeatable migrations, signed reviewer admission, origin and CSRF denial, subject restrictions and an authenticated dashboard. Two workers processed the same synthetic wallet to cursor 24 with four fills. Restart retained command receipts. A misconfigured replacement failed startup and the prior instance continued serving the scoped session. This verifies failed-candidate recovery. Cross-version restore and actual Railway ingress, issuer and egress controls require operator qualification. [Container rehearsal](https://github.com/SolutioneersInfotech/predator/actions/runs/49071904292)

The local full run recorded 66/67 at an intermediate revision. The B09 test passed. The vertical-slice test exhausted a fixed number of API requests while the replay still made progress. The test now requires advancing cursors with a bounded elapsed-time deadline. The historical B14-A local lease failure remains recorded separately.

Independent concurrency review checked claim fencing, lock release and diagnostic limitations. Security review identified missing same-origin routing and missing positive assertion/session checks. The private web proxy, signed session exchange, scoped dashboard and rehearsal checks address those findings. Base image tags remain mutable. Retain the deployed image digests for rollback. Protected staging is inactive. No billing or public deployment took place.

Session metadata for the final evidence pass identifies gpt-6.2-astra. High effort was requested for lease investigation. Effective effort and session ID unavailable.
