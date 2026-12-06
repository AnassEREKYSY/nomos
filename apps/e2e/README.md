# Browser tests

Playwright drives Chromium through the real app: the production builds of the web app and the API, a real
PostgreSQL. CI runs them on every pull request (job "Browser tests").

## Run them locally

1. Start Postgres and Redis (`docker compose -f docker-compose.dev.yml up -d`), migrate and seed.
2. Start the API with `TRUST_PROXY=127.0.0.1`, and the web app with `API_INTERNAL_URL` pointing at it.
3. `pnpm --filter @nomos/e2e e2e`

Each test signs up its own account and gets its own client address (`x-forwarded-for`, trusted only because the API
is told the web server on 127.0.0.1 is its proxy). Tests never share data, so they run in parallel.
