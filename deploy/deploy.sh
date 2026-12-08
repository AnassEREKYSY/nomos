#!/usr/bin/env bash
# Deploys Nomos on the server. Run by GitHub Actions over SSH after CI passes on main; also by hand:
#   cd ~/nomos && NOMOS_TAG=<commit> ./deploy.sh
#
# It changes files in ~/nomos and Nomos's own containers and images, nothing else: not the reverse proxy (its
# site file and the certificate are a one-time setup by hand, README.md), not the other apps' images, not the
# server user's Docker login, which every app on this server shares.
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/nomos}"
DOMAIN="${NOMOS_DOMAIN:-nomos.anasserekysy.com}"
PROXY="${PROXY_CONTAINER:-reverse-proxy}"
REGISTRY="ghcr.io/anasserekysy"
TAG="${NOMOS_TAG:?NOMOS_TAG (the commit to deploy) is missing}"
cd "$APP_DIR"
# Nomos's own Docker client config: logging in to the registry here must never replace or remove the
# credentials the other apps' deploys rely on in ~/.docker/config.json.
export DOCKER_CONFIG="$APP_DIR/.docker"
install -m 700 -d "$DOCKER_CONFIG" backups
# DOCKER_CONFIG also moves where the CLI looks for its plugins (docker compose among them). Reuse the user's
# plugins folder through a link: read, never changed.
if [ -d "$HOME/.docker/cli-plugins" ] && [ ! -d "$DOCKER_CONFIG/cli-plugins" ]; then
  ln -sfn "$HOME/.docker/cli-plugins" "$DOCKER_CONFIG/cli-plugins"
fi
COMPOSE=(docker compose -f docker-compose.prod.yml)
KEEP_BACKUPS="${NOMOS_KEEP_BACKUPS:-14}"

say() { printf '\033[0;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*"; }
die() {
  printf '\033[0;31mxx  %s\033[0m\n' "$*"
  exit 1
}
docker compose version >/dev/null 2>&1 || die "docker compose isn't available to this script"
docker info >/dev/null 2>&1 || die "Can't reach the Docker daemon from this script"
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

# 4. Backup before the migrations: a rollback starts the previous code on a database the new migrations already
#    changed, so this dump is the way back to the previous schema. Invoices must be kept for 10 years.
dump=""
if "${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -qx postgres; then
  dump="backups/nomos-$(date -u +%Y%m%dT%H%M%SZ)-before-${TAG:0:12}.dump"
  say "Backing up the database to ~/nomos/$dump"
  "${COMPOSE[@]}" exec -T postgres pg_dump -U nomos_owner -Fc nomos > "$dump.part" || {
    rm -f "$dump.part"
    die "Backup failed: nothing changed"
  }
  mv "$dump.part" "$dump" && chmod 600 "$dump"
  # Only the deploys' own dumps: the daily ones (backup.sh) keep their own retention.
  ls -1t backups/*-before-*.dump 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f
fi

# 5. Start. Migrations run first (the migrate service); the API and web must report healthy.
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
  [ -n "$dump" ] && warn "If the previous version misbehaves on the migrated database, restore ~/nomos/$dump (README.md)"
  die "Deploy of $TAG failed"
fi
"${COMPOSE[@]}" ps

# 6. Is Nomos on its domain yet? The proxy picks up new container addresses by itself (resolver variables in
#    nomos.conf), so a deploy never reloads it.
if ! docker exec "$PROXY" test -f /etc/nginx/conf.d/nomos.conf 2>/dev/null; then
  warn "No nomos.conf in the reverse proxy yet: Nomos runs, but isn't on $DOMAIN until the one-time setup (README.md)."
fi

# Only Nomos's own old images: the label is set on every Nomos image, and on no other app's.
docker image prune -f --filter "label=org.opencontainers.image.source=https://github.com/AnassEREKYSY/nomos" >/dev/null || true
say "Deployed $TAG"
