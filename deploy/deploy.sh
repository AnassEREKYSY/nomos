#!/usr/bin/env bash
# Deploys Nomos on the server. Run by GitHub Actions over SSH after CI passes on main; also by hand:
#   cd ~/nomos && NOMOS_TAG=<commit> ./deploy.sh
#
# It changes files in ~/nomos and Nomos's own containers, nothing else. The one thing shared with the other apps
# is the reverse-proxy container: it is reloaded only after `nginx -t` passes, so its configuration is never
# left broken. Its site file and the certificate are a one-time manual setup (README.md).
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/nomos}"
DOMAIN="${NOMOS_DOMAIN:-nomos.anasserekysy.com}"
PROXY="${PROXY_CONTAINER:-reverse-proxy}"
REGISTRY="ghcr.io/anasserekysy"
TAG="${NOMOS_TAG:?NOMOS_TAG (the commit to deploy) is missing}"
cd "$APP_DIR"
COMPOSE=(docker compose -f docker-compose.prod.yml)

say() { printf '\033[0;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*"; }
die() {
  printf '\033[0;31mxx  %s\033[0m\n' "$*"
  exit 1
}
env_get() { grep "^$1=" .env | tail -n1 | cut -d= -f2- || true; }
env_set() {
  { grep -v "^$1=" .env || true; printf '%s=%s\n' "$1" "$2"; } > .env.tmp
  mv .env.tmp .env
  chmod 600 .env
}

# 1. Settings. The passwords are generated here, once, and never leave this server.
if [ ! -f .env ]; then
  say "First deploy: writing .env with new passwords"
  sh ./new-env.sh .env "https://$DOMAIN"
fi
chmod 600 .env
docker network inspect web >/dev/null 2>&1 || die "The shared 'web' network is missing: is the reverse proxy set up?"
subnet=$(docker network inspect web -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' | awk '{print $1}')
[ -n "$subnet" ] || die "Could not read the 'web' network's subnet"
env_set NOMOS_TRUST_PROXY "$subnet"

# 2. Ports for the health checks: free, or already Nomos's.
web_port=$(env_get NOMOS_WEB_PORT)
api_port=$(env_get NOMOS_API_PORT)
for port in "${web_port:-3100}" "${api_port:-4100}"; do
  if ss -ltnH "( sport = :$port )" | grep -q . && ! docker ps --format '{{.Names}} {{.Ports}}' | grep -E "^nomos-" | grep -q ":$port->"; then
    die "Port $port on this server is taken by something else: set NOMOS_WEB_PORT / NOMOS_API_PORT in .env"
  fi
done

# 3. Pull the new images first: if that fails, the running version stays up untouched.
previous_api=$(env_get NOMOS_API_IMAGE)
previous_web=$(env_get NOMOS_WEB_IMAGE)
env_set NOMOS_API_IMAGE "$REGISTRY/nomos-api:$TAG"
env_set NOMOS_WEB_IMAGE "$REGISTRY/nomos-web:$TAG"
if [ -n "${GHCR_TOKEN:-}" ]; then
  printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "${GHCR_USER:?}" --password-stdin >/dev/null
fi
say "Pulling $TAG"
if ! "${COMPOSE[@]}" pull --quiet; then
  [ -n "$previous_api" ] && env_set NOMOS_API_IMAGE "$previous_api" && env_set NOMOS_WEB_IMAGE "$previous_web"
  docker logout ghcr.io >/dev/null 2>&1 || true
  die "Pull failed: nothing changed"
fi
docker logout ghcr.io >/dev/null 2>&1 || true

# 4. Start. Migrations run first (the migrate service); the API and web must report healthy.
say "Starting $TAG"
if ! "${COMPOSE[@]}" up -d --remove-orphans --wait --wait-timeout 180; then
  warn "The new version did not become healthy. Logs:"
  "${COMPOSE[@]}" logs --no-color --tail 80 migrate nomos-api nomos-web worker || true
  if [ -n "$previous_api" ]; then
    warn "Rolling back to $previous_api"
    env_set NOMOS_API_IMAGE "$previous_api"
    env_set NOMOS_WEB_IMAGE "$previous_web"
    "${COMPOSE[@]}" up -d --remove-orphans --wait --wait-timeout 180 || true
  fi
  die "Deploy of $TAG failed"
fi
"${COMPOSE[@]}" ps

# 5. The reverse proxy: reloaded only if its whole configuration is valid.
if docker exec "$PROXY" test -f /etc/nginx/conf.d/nomos.conf 2>/dev/null; then
  if docker exec "$PROXY" nginx -t >/dev/null 2>&1; then
    docker exec "$PROXY" nginx -s reload >/dev/null && say "Reverse proxy reloaded"
  else
    warn "The reverse proxy's configuration doesn't pass nginx -t: not reloaded. Nomos runs, but check it."
  fi
else
  warn "No nomos.conf in the reverse proxy yet: Nomos runs, but isn't on $DOMAIN until the one-time setup (README.md)."
fi

docker image prune -f >/dev/null || true
say "Deployed $TAG"
