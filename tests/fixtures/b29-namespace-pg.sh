#!/bin/sh
# Private native PG16 anchor. Roles are synthetic topology probes only.
set -eu
test "$B29_NAMESPACE_DISPOSABLE" = 1
test -e /.dockerenv
test "$(id -u)" != 0
test "$(ls /sys/class/net)" = lo
test "$(wc -l < /proc/net/route)" = 1
umask 077
for value in "$B29_FIXTURE_ADMIN" "$B29_FIXTURE_KERNEL" "$B29_FIXTURE_API" "$B29_FIXTURE_PAPER"; do
 test "${#value}" = 64
 case "$value" in *[!0-9a-f]*) exit 1;; esac
done
bin=/usr/lib/postgresql/16/bin
data=/tmp/b29-namespace-data
printf '%s\n' "$B29_FIXTURE_ADMIN" > /tmp/pw
"$bin/initdb" -D "$data" --auth=scram-sha-256 --username=postgres --pwfile=/tmp/pw --no-locale >/dev/null
rm /tmp/pw
"$bin/pg_ctl" -D "$data" -l /tmp/pg.log -o "-h 127.0.0.1 -p 55439 -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=16" -w start >/dev/null
export PGPASSWORD="$B29_FIXTURE_ADMIN"
"$bin/psql" -h 127.0.0.1 -p 55439 -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null <<SQL
CREATE SCHEMA topology;
REVOKE ALL ON SCHEMA topology FROM PUBLIC;
CREATE ROLE topology_kernel LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$B29_FIXTURE_KERNEL';
CREATE ROLE topology_api LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$B29_FIXTURE_API';
CREATE ROLE topology_paper LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$B29_FIXTURE_PAPER';
CREATE TABLE topology.kernel (receipt int NOT NULL); INSERT INTO topology.kernel VALUES (1);
CREATE TABLE topology.api (receipt int NOT NULL); INSERT INTO topology.api VALUES (1);
CREATE TABLE topology.paper (receipt int NOT NULL); INSERT INTO topology.paper VALUES (1);
GRANT USAGE ON SCHEMA topology TO topology_kernel,topology_api,topology_paper;
GRANT SELECT ON topology.kernel TO topology_kernel;
GRANT SELECT ON topology.api TO topology_api;
GRANT SELECT ON topology.paper TO topology_paper;
SQL
unset PGPASSWORD B29_FIXTURE_ADMIN B29_FIXTURE_KERNEL B29_FIXTURE_API B29_FIXTURE_PAPER
"$bin/pg_ctl" -D "$data" -m fast -w stop >/dev/null
printf '%s\n' topology-anchor-initialized
exec "$bin/postgres" -D "$data" -h 127.0.0.1 -p 55439 -c "unix_socket_directories=" -c shared_buffers=16MB -c max_connections=16
