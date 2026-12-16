#!/usr/bin/env bash
# Run from the repository root with tools that are already installed.
set -euo pipefail
umask 077
test -f nginx.conf && test -f prisma/schema.prisma || exit 1
export HOME="$PWD/.local" TMPDIR="$PWD/.local" XDG_CACHE_HOME="$PWD/.local/cache"
export npm_config_cache="$HOME/npm" npm_config_offline=true PATH="$PWD/node_modules/.bin:$PATH"
export CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=true NO_UPDATE_NOTIFIER=1
export NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost
mkdir -p "$HOME/nginx/logs"
nginx_bin="$HOME/nginx/sbin/nginx"
if [[ ! -x "$nginx_bin" ]]; then nginx_bin=$(command -v nginx); fi
for tool in initdb pg_ctl createdb psql curl node npm prisma; do command -v "$tool" >/dev/null; done
export PGHOST=127.0.0.1 PGPORT=55319 PGUSER=wallet
unset PGHOSTADDR PGSERVICE PGOPTIONS PGDATABASE
database=wallet
case "${1:-}" in
  --verify) database="verify_$(date +%Y%m%d%H%M%S)_$$";;
  '') ;;
  *) echo 'Usage: bash scripts/local.sh [--verify]' >&2; exit 2;;
esac
export DATABASE_URL="postgresql://wallet@127.0.0.1:55319/$database"
data="$HOME/db"
if [[ -f "$data/postmaster.pid" ]]; then echo "Local cluster already running" >&2; exit 1; fi
if [[ ! -f "$data/PG_VERSION" ]]; then
 initdb -D "$data" -U wallet -A trust -E UTF8 --locale=C
fi
if [[ "$database" != wallet ]]; then
  npm run lint
  npm test
  prisma validate
else
  npm run build
fi
sed -e '/resolver /d' -e 's/app-1:3917 resolve/127.0.0.1:13917/' \
 -e 's/app-2:3917 resolve/127.0.0.1:13918/' -e 's/listen 80/listen 127.0.0.1:13919/' \
 -e 's|access_log /dev/stdout|access_log logs/access.log|' nginx.conf > "$HOME/nginx/local.conf"
"$nginx_bin" -p "$HOME/nginx/" -e stderr -t -c "$PWD/nginx.conf"
"$nginx_bin" -p "$HOME/nginx/" -e stderr -t -c local.conf
pg_ctl -D "$data" -l "$HOME/pg.log" -o "-h 127.0.0.1 -p 55319 -k '$HOME'" start
pids=()
cleanup(){
 trap - EXIT INT TERM
 for pid in "${pids[@]:-}"; do if [[ -n "$pid" ]]; then kill -TERM "$pid" 2>/dev/null || true; fi; done
 wait || true
 if [[ -f "$data/postmaster.pid" ]]; then pg_ctl -D "$data" -m fast stop; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM
sql(){ psql -X -v ON_ERROR_STOP=1 -At -d "$database" -c "$1"; }
if [[ "$database" != wallet ]] || [[ $(psql -X -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='wallet'") != 1 ]]; then
 createdb "$database"
fi
prisma migrate deploy
if [[ "$database" != wallet ]]; then
 prisma migrate deploy
 prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
 [[ $(sql 'SELECT count(*) FROM transactions') = 70 ]]
 node tests/query-count.mjs
fi
start_app(){
 local i=$1 port=$((13916+$1))
 HOST=127.0.0.1 INSTANCE_ID=app-$i PORT=$port node dist/main.js > "$HOME/app$i.log" 2>&1 &
 pids[$i]=$!
 curl -q --retry 10 --retry-connrefused --retry-delay 1 -fs "http://127.0.0.1:$port/ready" | grep -F "app-$i"
 kill -0 "${pids[$i]}"
}
start_app 1
start_app 2
"$nginx_bin" -p "$HOME/nginx/" -e stderr -c local.conf -g 'daemon off;' &
pids[0]=$!
curl -q --retry 5 --retry-connrefused --retry-delay 1 -fs http://127.0.0.1:13919/ready
kill -0 "${pids[0]}"
export API_URL=http://127.0.0.1:13919/graphql
echo " GraphQL at $API_URL"
if [[ "$database" = wallet ]]; then
 wait "${pids[0]}"
 exit
fi
node tests/capture.mjs > "$HOME/verified.md"
if [[ -f README.md ]] && grep -q '^## Seed responses$' README.md; then
  sed -n '/^## Seed responses/,$p' README.md | cmp - "$HOME/verified.md"
fi
export WALLET_TEST_DB=yes
API_URL=http://127.0.0.1:13917/graphql EXPECT_REPLICAS=1 npm run integration
EXPECT_REPLICAS=2 npm run integration
[[ $(sql 'SELECT count(*) FROM account_discrepancies') = 0 ]]
echo 'Reconciled all balances and holds'
kill -TERM "${pids[1]}"
wait "${pids[1]}" || true
unset 'pids[1]'
for i in 1 2 3 4; do
 curl -q -fsS "$API_URL" -H 'Content-Type: application/json' -d '{"query":"{ping}"}' | grep -F '"ping":"pong"'
done
start_app 1
sleep 4
for i in 1 2 3 4; do curl -q -fsS http://127.0.0.1:13919/ready; echo; done > "$HOME/peers.log"
grep -F app-1 "$HOME/peers.log"
grep -F app-2 "$HOME/peers.log"
check="SELECT count(*),sum(amount) FROM transactions"
before=$(sql "$check")
pg_ctl -D "$data" -m fast stop
node tests/outage.mjs
pg_ctl -D "$data" -l "$HOME/pg.log" start -o "-h 127.0.0.1 -p 55319 -k '$HOME'"
[[ $(sql "$check") = "$before" ]]
[[ $(sql 'SELECT count(*) FROM account_discrepancies') = 0 ]]
node tests/capture.mjs > "$HOME/restarted.md"
cmp "$HOME/verified.md" "$HOME/restarted.md"
echo "Verified recovery and persistence in $database"
