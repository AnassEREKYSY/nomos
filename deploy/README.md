# Deploying Nomos

Every push to `main` that passes CI is deployed by `.github/workflows/deploy.yml`:

1. It builds the two images and pushes them to `ghcr.io/anasserekysy/nomos-api` and `nomos-web`, tagged with the commit.
2. It copies this folder to `~/nomos` on the server and runs `deploy.sh`.
   - First deploy only: `.env` is written there with new random passwords (`new-env.sh`). They never leave the server.
   - The new images are pulled before anything stops, so a failed pull changes nothing.
   - The database is dumped to `~/nomos/backups` before the migrations run.
   - Migrations run, then the API, the worker and the web app start. If they don't report healthy within 3 minutes, the previous version is started again.
3. It checks `https://nomos.anasserekysy.com` from outside, including that rate limits can't be dodged with a fake `X-Forwarded-For`.

CI publishes the exact images it tested, and the deploy only pulls them. The deploy's token is read-only.

`deploy.sh` changes files in `~/nomos` and Nomos's own containers and images, and nothing else on the server:

- It never touches the reverse proxy. New container addresses are picked up through Docker's DNS, so no reload is needed.
- It never touches the other apps' images.
- It never touches the shared Docker login in `~/.docker`. It uses `~/nomos/.docker`.

## How it fits on the server

The server's `reverse-proxy` container (Nginx, compose project in `/opt/nginx`) serves every app. It reads its sites from `/opt/nginx/conf.d` and its certificates from the host's `/etc/letsencrypt`, and reaches apps over the shared `web` Docker network.

- `nomos-api` and `nomos-web` join `web`. Those names belong to no other app.
- Postgres, Redis and the worker stay on Nomos's own network.
- Ports `127.0.0.1:3100` (web) and `127.0.0.1:4100` (API) exist only for the deploy's health checks.

## One-time HTTPS setup (needs sudo, about 5 minutes)

Do this once, after the first deploy has run. Every Nginx step tests the whole configuration before reloading. If the test fails, it puts things back as they were, so the other sites keep running.

1. DNS: check that `nomos.anasserekysy.com` points to the server.

   ```bash
   dig +short nomos.anasserekysy.com
   ```

2. Add the HTTP-only site, so the certificate challenge can be answered:

   ```bash
   sudo cp ~/nomos/nomos-http-only.conf /opt/nginx/conf.d/nomos.conf
   docker exec reverse-proxy nginx -t && docker exec reverse-proxy nginx -s reload \
     || { sudo rm -f /opt/nginx/conf.d/nomos.conf; echo "Undone: nothing changed"; }
   ```

3. Get the certificate, by the same method as MarketPulse and Skinet:

   ```bash
   sudo certbot certonly --webroot -w /etc/letsencrypt/acme-webroot -d nomos.anasserekysy.com
   ```

4. Switch to the full site:

   ```bash
   sudo cp ~/nomos/nomos.conf /opt/nginx/conf.d/nomos.conf
   docker exec reverse-proxy nginx -t && docker exec reverse-proxy nginx -s reload \
     || { sudo cp ~/nomos/nomos-http-only.conf /opt/nginx/conf.d/nomos.conf; echo "Undone: back to step 2"; }
   curl -fsS https://nomos.anasserekysy.com/api/v1/health
   ```

The certificate renews like the others on the server. Only `nomos.conf` refers to it.

## By hand

```bash
cd ~/nomos
NOMOS_TAG=<commit> ./deploy.sh                      # deploy or roll back to any pushed commit
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f nomos-api worker
```

Images are private, so a manual deploy of a commit not yet pulled needs `docker login ghcr.io` first.

## Turn on email (once, optional)

Without email, Nomos works but sends nothing: no verification links, no unlock links, no reminders. To turn it on:

1. Create the provider account and an SMTP key. Brevo's free plan sends 300 emails a day. Verify the sender address, or better the whole domain, so the emails don't land in spam.
2. On the server, add two lines to `~/nomos/.env`, with `@` in the login written as `%40`:

   ```bash
   nano ~/nomos/.env
   # SMTP_URL=smtp://LOGIN:SMTP_KEY@smtp-relay.brevo.com:587
   # MAIL_FROM=factures@anasserekysy.com
   # OPS_ALERT_EMAIL=you@example.com   (the worker emails you when Redis passes 80 % of its memory limit)
   ```

3. Restart the API and the worker so they read it:

   ```bash
   cd ~/nomos && docker compose -f docker-compose.prod.yml up -d nomos-api worker
   ```

The key stays on the server: it is never in GitHub. From then on:

- new accounts get a confirmation link;
- existing accounts see a banner to confirm theirs;
- locked accounts get an unlock link;
- reminders go out only for companies whose owner has confirmed their email, at most 30 a day per company (5 in its first week).

## Pin the server's SSH key (once, recommended)

Without it, each deploy trusts whatever answers at the server's address.

1. On the server, print the key's fingerprint:

   ```bash
   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
   ```

2. On your computer, read the key and compare the fingerprint:

   ```bash
   ssh-keyscan -t ed25519 <server ip> > known_hosts.txt
   ssh-keygen -lf known_hosts.txt
   ```

3. If the two fingerprints match, add the content of `known_hosts.txt` as the repository secret `VPS_KNOWN_HOSTS`.

## Backups

- **Before every deploy:** `deploy.sh` dumps the database to `~/nomos/backups` before migrating. It keeps the last 14 and names the dump in its output.
- **Every day:** install the backup once, without sudo, then check it ran the next day:

  ```bash
  (crontab -l 2>/dev/null; echo '17 3 * * * $HOME/nomos/backup.sh >> $HOME/nomos/backups/backup.log 2>&1') | crontab -
  ```

- **Off the server, before real invoices:** these dumps share the database's disk. Invoices must be kept for 10 years, so copy them to storage elsewhere. This is still to be decided: an object storage account (for example Backblaze B2's free tier or OVH Object Storage) with `rclone`, encrypted.

Restore a dump. This replaces the current database:

```bash
cd ~/nomos
docker compose -f docker-compose.prod.yml stop nomos-api worker nomos-web
docker compose -f docker-compose.prod.yml exec -T postgres pg_restore -U nomos_owner -d nomos --clean --if-exists --single-transaction < backups/<file>.dump
docker compose -f docker-compose.prod.yml start nomos-api worker nomos-web
```

## Migrations and rollbacks

A failed deploy starts the previous version again, on a database the new migrations may already have changed. So a migration must never break the version before it:

1. Add columns and tables in one release.
2. Remove or rename them in a later one, once nothing reads them.

If that rule was broken, the dump taken before the deploy is the way back.

## Privacy contact

The privacy page (`/privacy`) shows an address for data requests. Set it once in `~/nomos/.env`:

```
CONTACT_EMAIL=you@example.com
```

and redeploy (or `docker compose -f docker-compose.prod.yml up -d nomos-web`). Without it the page points to the
GitHub project.
