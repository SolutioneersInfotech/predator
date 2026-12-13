#!/usr/bin/env bash
# Disposable GitHub runner only. No existing project or named volume is reused.
set -eu
dir=$(mktemp -d)
prefix=ta-check-$(openssl rand -hex 5)
net=$prefix-net
cleanup(){
  for name in api worker1 worker2 pg; do docker rm -f "$prefix-$name" >/dev/null 2>&1 || true; done
  docker network rm "$net" >/dev/null 2>&1 || true
  rm -rf "$dir"
}
trap cleanup EXIT
docker build -t "$prefix" .
docker network create --internal "$net" >/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=db.railway.internal -addext subjectAltName=DNS:db.railway.internal -keyout "$dir/server.key" -out "$dir/server.crt" >/dev/null 2>&1
export TA_POSTGRES_CA="$(cat "$dir/server.crt")" TA_PROFILE=protected-synthetic-paper B03_HOST=db.railway.internal B03_PORT=5432
for k in B03_ADMIN B03_PAPER B03_BACKTEST B04_PAPER B04_BACKTEST B12_LINEAR_PAPER B12_LINEAR_BACKTEST; do export "${k}_PASSWORD=$(openssl rand -hex 32)"; done
export POSTGRES_PASSWORD="$B03_ADMIN_PASSWORD"
docker run -d --name "$prefix-pg" --network "$net" --network-alias "$B03_HOST" --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD --entrypoint sh -v "$dir:/certs:ro" postgres:16.11-bookworm -c 'cp /certs/server.* /tmp/ && chown postgres:postgres /tmp/server.* && chmod 600 /tmp/server.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key' >/dev/null
for i in {1..40};do docker exec "$prefix-pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null && break; sleep 1;done
common=(--network "$net" -e TA_POSTGRES_CA -e TA_PROFILE -e B03_HOST -e B03_PORT)
for pass in 1 2; do docker run --rm "${common[@]}" -e TA_MIGRATION_APPROVAL=dedicated-synthetic-cluster -e B03_ADMIN_PASSWORD -e B03_PAPER_PASSWORD -e B03_BACKTEST_PASSWORD -e B04_PAPER_PASSWORD -e B04_BACKTEST_PASSWORD -e B12_LINEAR_PAPER_PASSWORD -e B12_LINEAR_BACKTEST_PASSWORD "$prefix" node deploy/migrate.mjs; done
for n in worker1 worker2; do docker run -d --name "$prefix-$n" "${common[@]}" -e B14_OPS_DIR=/tmp/ops -e B12_LINEAR_PAPER_PASSWORD "$prefix" node deploy/worker.mjs >/dev/null; done
export TA_ISSUER_PUBLIC_KEY="$(openssl pkey -in "$dir/server.key" -pubout)"
docker run -d --name "$prefix-api" "${common[@]}" -e TA_ISSUER_PUBLIC_KEY -e TA_ORIGIN=https://review.invalid -e TA_ISSUER=https://issuer.invalid -e TA_AUDIENCE=review -e TA_REVIEWER_SUB=reviewer -e B04_PAPER_PASSWORD -e B12_LINEAR_PAPER_PASSWORD "$prefix" >/dev/null
probe(){ docker exec "$prefix-api" node --input-type=module -e 'if(process.getuid()===0||!(await fetch("http://localhost:8080/health")).ok)process.exit(1); if((await fetch("http://localhost:8080/api/v1/session",{headers:{Host:"review.invalid"}})).status!==401)process.exit(1)'; }
for i in {1..25};do if probe 2>/dev/null;then break;fi;sleep 1;done
probe
for n in worker1 worker2;do docker exec "$prefix-$n" node -e 'let h=require("/tmp/ops/worker.json");if(h.status!=="ready"||Date.now()-h.at>15000)process.exit(1)';done
docker restart "$prefix-api" "$prefix-worker1" >/dev/null
for i in {1..25};do if probe 2>/dev/null;then break;fi;sleep 1;done
probe
docker exec -i "$prefix-api" node deploy/probe-session.mjs <"$dir/server.key"
# A failed replacement gets no traffic. Verify the pinned predecessor still serves sessions.
if docker run --rm "${common[@]}" "$prefix" node dist/staging/api.js; then exit 1; fi
probe
docker exec -i "$prefix-api" node deploy/probe-session.mjs <"$dir/server.key"
