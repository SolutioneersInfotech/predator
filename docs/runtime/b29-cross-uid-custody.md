# Staged B29 cross-UID transport custody

This does not activate a production API/kernel split, create protected paths,
change GCP services, or assert deployment readiness. The legacy same-UID 0700
fixture and existing protocol/transport tests remain. The opt-in config
`crossUidCustody:{version:"testnet-cross-uid-path.1",kernelUid,apiUid,socketGid}`
requires explicit distinct non-root IDs and dedicated group. Malformed or
missing split identity must not select the sameUID mode implicitly; a malformed
**present** split property rejects. This config is not constructed by any runtime
production factory or environment parser in this prerequisite.

Fixed sockets: `/run/tradeastra-control/sockets/{control,command,retirement,refresh,admission,reveal,enroll,disconnect}.sock`.
`/` and `/run` root-owned, physical directories, no group/other write or special
bits. `/run/tradeastra-control` root-owned exact0750 with dedicated group; leaf
`sockets` kernel-owned exact0750, same group. Every ancestor must be physical,
non-symlink, and exact device/inode across prebind, bound socket and readiness.
Socket is created by kernel with umask0077, exact0700 before chmod and exact0660
after; kernel owner, dedicated group, nlink1, exact dev/ino. Only ENOENT before
creation, never unlink/chmod an unverified stale file. API cannot write either
directory by Unix mode, cannot chmod kernel-owned socket. API and kernel real/
effective UIDs must differ and exactly match configuration, real/effective GIDs
and sole primary group equal dedicated socketGid. No root daemon caller.

**External root attestation remains mandatory**: exact dedicated group
membership limited to both identities; all relevant path/credential access ACLs
including named/default ACLs absent, fixed physical path and root-owned trusted
ancestors; unique trusted kernel owner process, no capabilities (especially
DAC_OVERRIDE/FOWNER/SYS_ADMIN) or privileged supplementary groups in either
runtime; independent kernel/API certificate custody and exact leaf pins, no key
read across UIDs. Unix mode bits alone do not establish ACL absence, group
directory membership, deployed UID provenance, or actual peer PID. Node TLS over
UDS has no native SO_PEERCRED assertion in this implementation; peer identity
is mTLS CA validation plus pinned leaf certificate, not an OS PID claim. Root and
sole kernel are trusted path actors. Node owns listener unlink on close; do not
replace a kernel-owned socket before physical owner exits. If identity changes,
refuse operation; no fallback and no manual stale unlink. Deployment helper and
attestation to enforce these external facts are separate unactivated work.

Client preconnect physical snapshot and recheck after secureConnect/peer
verification before write, and after reply, reject substitution. Server validates
bound path and parent before mode change, verifies exact ready path and peer
before reading then rechecks before dispatch and response. Existing per-capability
ABI, request limits and deadlines unchanged; after a sent command uncertain
outcome remains unknown, never retry.

Hosted fixture is a separate disposable Docker container on GitHub's Linux
runner, read-only repo/dependencies, network none, tmpfs `/run` and `/tmp`, only
fixture setup capabilities, setpriv drops privileges and supplemental groups,
fresh synthetic certs, no host credentials/services/socket namespace. Negative
cases include wrong UID/group, CA-valid wrong peer pin, stale file/socket,
symlink, path/physical inode and mode substitution, unauthorized API file/key
access, malformed ABI/oversize. Existing mandatory sameUID CI continues. The
fixture explicitly refuses execution outside the disposable container. Never
work around local sandbox AF_UNIX denial; hosted result must be independently
checked before claiming real separate-UID verification.
