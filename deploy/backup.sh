#!/usr/bin/env bash
# Daily database backup, no sudo needed. Install once with `crontab -e` (README.md, "Backups"):
#   17 3 * * * $HOME/nomos/backup.sh >> $HOME/nomos/backups/backup.log 2>&1
# Keeps the last NOMOS_KEEP_DAILY dumps (default 30) in ~/nomos/backups. They are on the same disk as the database:
# copy them off the server too (README.md) before Nomos holds real invoices.
set -euo pipefail
cd "${APP_DIR:-$HOME/nomos}"
install -m 700 -d backups
dump="backups/nomos-$(date -u +%Y%m%dT%H%M%SZ)-daily.dump"
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U nomos_owner -Fc nomos > "$dump.part"
mv "$dump.part" "$dump" && chmod 600 "$dump"
ls -1t backups/*-daily.dump | tail -n +$((${NOMOS_KEEP_DAILY:-30} + 1)) | xargs -r rm -f
echo "$(date -u +%FT%TZ) $dump $(du -h "$dump" | cut -f1)"
