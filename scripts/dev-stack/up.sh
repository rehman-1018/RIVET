#!/usr/bin/env bash
# Starts the LOCAL STAND-IN stack: Postgres 16 + PostgREST (real) + gateway/auth stand-in on :54321. Idempotent. Needs root + apt postgresql.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$HERE/../.."; RUN=/tmp/rivet-stack; mkdir -p $RUN
pg_lsclusters | grep -q online || pg_ctlcluster 16 main start; sleep 2
PSQL="runuser -u postgres -- psql -v ON_ERROR_STOP=1 -q"
if ! $PSQL -lqt | cut -d'|' -f1 | grep -qw rivet; then
  runuser -u postgres -- createdb rivet
  $PSQL -d rivet -f "$HERE/bootstrap.sql"
fi
# Incremental: apply every migration not yet recorded (databases created before tracking existed are backfilled).
$PSQL -d rivet -c "create table if not exists public._stack_applied(name text primary key)"
if [ "$($PSQL -d rivet -At -c "select count(*) from public._stack_applied")" = "0" ] && [ "$($PSQL -d rivet -At -c "select to_regclass('public.incidents') is not null")" = "t" ]; then
  for n in 20261125000001_rivet_schema.sql 20261126000001_incident_operations.sql; do $PSQL -d rivet -c "insert into public._stack_applied values ('$n') on conflict do nothing"; done
fi
for f in "$ROOT"/supabase/migrations/*.sql; do n=$(basename "$f")
  if [ "$($PSQL -d rivet -At -c "select count(*) from public._stack_applied where name='$n'")" = "0" ]; then echo "applying $n"; $PSQL -d rivet -f "$f"; $PSQL -d rivet -c "insert into public._stack_applied values ('$n')"; fi
done
[ -f $RUN/secret ] || head -c 48 /dev/urandom | base64 | tr -d '/+=\n' | head -c 48 > $RUN/secret
SECRET=$(cat $RUN/secret)
if [ ! -x $RUN/postgrest ]; then
  curl -sL https://github.com/PostgREST/postgrest/releases/download/v12.2.3/postgrest-v12.2.3-linux-static-x64.tar.xz | tar -xJ -C $RUN
fi
cat > $RUN/postgrest.conf <<CONF
db-uri = "postgres://authenticator:authenticator_local_pw@127.0.0.1:5432/rivet"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$SECRET"
server-host = "127.0.0.1"
server-port = 3001
CONF
alive() { [ -f "$RUN/$1.pid" ] && kill -0 "$(cat "$RUN/$1.pid")" 2>/dev/null; }
alive postgrest || { nohup $RUN/postgrest $RUN/postgrest.conf >$RUN/postgrest.log 2>&1 & echo $! > $RUN/postgrest.pid; }
STACK_JWT_SECRET="$SECRET" node "$HERE/keys.mjs" > $RUN/keys.env
alive gateway || { STACK_JWT_SECRET="$SECRET" nohup node "$HERE/gateway.mjs" >$RUN/gateway.log 2>&1 & echo $! > $RUN/gateway.pid; }
sleep 2; echo "stack up. keys in $RUN/keys.env (local-only secrets, never commit)"
