# Deploying Nomos

Every push to `main` that passes CI is deployed by `.github/workflows/deploy.yml`:

1. It builds the two images and pushes them to `ghcr.io/anasserekysy/nomos-api` and `nomos-web`, tagged with the commit.
2. It copies this folder to `~/nomos` on the server and runs `deploy.sh`.
   - First deploy only: `.env` is written there with new random passwords (`new-env.sh`). They never leave the server.
   - The new images are pulled before anything stops, so a failed pull changes nothing.
   - Migrations run, then the API, the worker and the web app start. If they don't report healthy within 3 minutes, the previous version is started again.
   - The `reverse-proxy` container is reloaded, only if `nginx -t` passes.
3. It checks `https://nomos.anasserekysy.com` from outside, including that rate limits can't be dodged with a fake `X-Forwarded-For`.

`deploy.sh` changes files in `~/nomos` and Nomos's own containers, and nothing else on the server.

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

## Backups

The database lives in the `nomos_postgres-data` volume. A dump:

```bash
cd ~/nomos && docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U nomos_owner -Fc nomos > nomos-$(date +%F).dump
```
