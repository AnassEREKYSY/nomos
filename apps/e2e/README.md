# Browser tests

Playwright drives Chromium through the real app: the production builds of the web app and the API, a real
PostgreSQL. CI runs them on every pull request (job "Browser tests").

## Run them locally

1. Start Postgres and Redis (`docker compose -f docker-compose.dev.yml up -d`), migrate and seed.
2. Start the API with `TRUST_PROXY=127.0.0.1`, and the web app with `API_INTERNAL_URL` pointing at it.
3. `pnpm --filter @nomos/e2e e2e`

Each test signs up its own account and gets its own client address. There is no Nginx in these runs: the web server
forwards `/api` and passes the `x-forwarded-for` each test sets, and the API believes it only because it is started
with `TRUST_PROXY=127.0.0.1`. Production trusts Nginx alone (docs/architecture.md, "Client addresses").

- Use `http://localhost:3000`, not `127.0.0.1`: with `NODE_ENV=production` the session cookie is Secure, which
  browsers accept over plain http on localhost only.
- CI runs the API with `NODE_ENV=production` and the web app's standalone server. A local API in development sets
  cookies without Secure; the tests pass either way.
