#!/bin/sh
# Writes a new .env for docker-compose.prod.yml, with fresh random passwords, generated where it runs: on the
# server for production, on the runner in CI. Never overwrites an existing file.
#   sh new-env.sh .env https://nomos.anasserekysy.com
set -eu
out="${1:?usage: new-env.sh <file> <web origin>}"
origin="${2:?usage: new-env.sh <file> <web origin>}"
if [ -e "$out" ]; then
  echo "$out already exists: keeping it" >&2
  exit 1
fi
umask 077
secret() { openssl rand -hex 24; }
owner=$(secret)
api=$(secret)
worker=$(secret)
redis=$(secret)
pg_url() { printf 'postgres://%s:%s@postgres:5432/nomos' "$1" "$2"; }
{
  echo "WEB_ORIGIN=$origin"
  echo "POSTGRES_PASSWORD=$owner"
  echo "NOMOS_API_DB_PASSWORD=$api"
  echo "NOMOS_WORKER_DB_PASSWORD=$worker"
  echo "REDIS_PASSWORD=$redis"
  echo "NOMOS_OWNER_DATABASE_URL=$(pg_url nomos_owner "$owner")"
  echo "NOMOS_API_DATABASE_URL=$(pg_url nomos_api "$api")"
  echo "NOMOS_WORKER_DATABASE_URL=$(pg_url nomos_worker "$worker")"
  printf 'NOMOS_REDIS_URL=redis://:%s@redis:6379/0\n' "$redis"
} > "$out"
echo "Wrote $out with new passwords"
