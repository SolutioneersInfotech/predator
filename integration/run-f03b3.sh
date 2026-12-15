export TMPDIR="${TMPDIR:-/dev/shm}"
cd "$(dirname "$0")/.."
set -eu
export B03_HOST=127.0.0.1 B03_PORT=55593
B03_ADMIN_PASSWORD=$(openssl rand -hex 32)
B03_PAPER_PASSWORD=$(openssl rand -hex 32)
B03_BACKTEST_PASSWORD=$(openssl rand -hex 32)
export B03_ADMIN_PASSWORD B03_PAPER_PASSWORD B03_BACKTEST_PASSWORD
p="${F03_PG_NATIVE:?Set F03_PG_NATIVE to the disposable PostgreSQL native directory}"
export LD_LIBRARY_PATH="$p/lib"
dir=$(mktemp -d "$TMPDIR/f03b3-db.XXXXXX")
printf '%s' "$B03_ADMIN_PASSWORD" > "$dir.pw"
"$p/bin/initdb" -D "$dir" -U postgres --auth-host=scram-sha-256 --pwfile="$dir.pw" >/dev/null
rm "$dir.pw"
trap '"$p/bin/pg_ctl" -D "$dir" -m fast stop >/dev/null' EXIT
"$p/bin/pg_ctl" -D "$dir" -l "$dir/server.log" -o "-h 127.0.0.1 -p $B03_PORT -k $dir" -w start >/dev/null
node db/scripts/admin.mjs provision
node db/scripts/admin.mjs provision
node db/scripts/rehearse.mjs
export B04_PAPER_PASSWORD=$(openssl rand -hex 32) B04_BACKTEST_PASSWORD=$(openssl rand -hex 32)
node db/scripts/provision-identity.mjs
export B07_PAPER_PASSWORD=$(openssl rand -hex 32) B07_BACKTEST_PASSWORD=$(openssl rand -hex 32)
node db/scripts/provision-risk.mjs
export B08_PAPER_PASSWORD=$(openssl rand -hex 32) B08_BACKTEST_PASSWORD=$(openssl rand -hex 32)
node db/scripts/provision-execution.mjs
export B09_BACKTEST_PASSWORD=$(openssl rand -hex 32)
node db/scripts/provision-replay.mjs
export B10_OPERATOR_PASSWORD=$(openssl rand -hex 32) B10_FORWARD_PASSWORD=$(openssl rand -hex 32)
node db/scripts/provision-forward.mjs
node db/scripts/seed-fixtures.mjs
node db/scripts/seed-demo.mjs
export B12_LINEAR_PAPER_PASSWORD=$(openssl rand -hex 32) B12_LINEAR_BACKTEST_PASSWORD=$(openssl rand -hex 32)
node db/scripts/provision-linear.mjs
export B132_DB_PORT=$B03_PORT B132_DB_ADMIN_PASSWORD=$B03_ADMIN_PASSWORD
export B132_DB_OPERATOR_PASSWORD=$(openssl rand -hex 32)
export B132_TENANT=36a5e268-e2a0-4d9e-be84-8c8bba65b237 B132_ACCOUNT=0137ba24-9ec7-4ce4-9519-099156bc8ade B132_VENUE_USER=79
node db/scripts/provision-sandbox.mjs
export B11_OFFLINE_DEMO=1 B132B_OFFLINE_PAPER=1 F01_PICKS=1 B11_PORT=35795 B11_UI_DIST="${B11_UI_DIST:?Set B11_UI_DIST to the paired demo build}" B11_BROWSER_OUT="${B11_BROWSER_OUT:-/dev/shm/f03b3-shots}"
if [ "${F03_CHART_ONLY:-0}" != "1" ]; then python3 integration/browser-continuous.py; fi
python3 integration/browser-f03b3.py
