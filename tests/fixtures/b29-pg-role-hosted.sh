#!/bin/sh
# Only in the deliberately isolated, unprivileged hosted PG16 container.
set -eu
test "${B29_PG_ROLE_DISPOSABLE:-}" = 1
test -f /.dockerenv
test "$(id -un)" = postgres
test "$(id -u)" -ne 0
test "$(ls -1 /sys/class/net)" = lo
awk '$5=="/" && $6 ~ /^ro(,|$)/{ok=1} END{exit !ok}' /proc/self/mountinfo
awk '$5=="/tmp" && $6 ~ /^rw(,|$)/ && / - tmpfs /{ok=1} END{exit !ok}' /proc/self/mountinfo

grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
for cap in CapInh CapPrm CapEff CapAmb; do
  grep -Eq "^${cap}:[[:space:]]+0+$" /proc/self/status
done
# The test owns a new temporary cluster. Never accept a host, port, password,
# database path, existing cluster or executable directory from the caller.
test "$#" -eq 1
case "$1" in
  kernel-privileges) script=b29-kernel-privileges-postgres.mjs ;;
  kernel-session-retirement) script=b29-kernel-session-postgres.mjs ;;
  api-identity) script=b29-api-identity-postgres.mjs ;;
  api-data) script=b29-api-data-postgres.mjs ;;
  worker-research) script=b29-worker-research-postgres.mjs ;;
  worker-continuous) script=b29-worker-continuous-postgres.mjs ;;
  additive-role-plan) script=b29-additive-role-plan-postgres.mjs ;;
  *) exit 1 ;;
esac
pgbin=/usr/lib/postgresql/16/bin
# The exact PostgreSQL major/minor must match the repository's pinned image.
"$pgbin/postgres" --version | grep -Eq '^postgres \(PostgreSQL\) 16\.11([[:space:]]|$)'
test "$(node --version)" = v24.22.3
# Both the existing script's self-owned data_directory checks and the actual
# container isolation are mandatory. Every nonzero exit fails the matrix entry.
exec node --v8-pool-size=2 --import tsx "/repo/tests/fixtures/$script" "$pgbin"
