export TMPDIR="${TMPDIR:-/dev/shm}"
set -eu
export B03_HOST=127.0.0.1 B03_PORT=55594
B03_ADMIN_PASSWORD=$(openssl rand -hex 32)
p="${F03_PG_NATIVE:?Set F03_PG_NATIVE to the disposable PostgreSQL native directory}"
export LD_LIBRARY_PATH="$p/lib"
dir=$(mktemp -d "$TMPDIR/b17a-db.XXXXXX")
printf '%s' "$B03_ADMIN_PASSWORD" > "$dir.pw"
"$p/bin/initdb" -D "$dir" -U tradeastra_admin --auth-host=scram-sha-256 --pwfile="$dir.pw" >/dev/null
rm "$dir.pw"
trap '"$p/bin/pg_ctl" -D "$dir" -m fast stop >/dev/null' EXIT
"$p/bin/pg_ctl" -D "$dir" -l "$dir/server.log" -o "-h 127.0.0.1 -p $B03_PORT -k $dir" -w start >/dev/null
export B03_ADMIN_PASSWORD B03_ADMIN_USER=tradeastra_admin TA_BOOTSTRAP=fresh-dedicated-pg16
node deploy/gcp/verify.mjs "$dir/roles"
