# Nomos

> _νόμος_ (Greek): law, rule.

**Quotes and invoices that follow the rules of your country and your company type.**

Pick your country and your legal form, and Nomos writes compliant quotes and invoices for you: the right legal mentions, the right VAT treatment, legal numbering with no gaps, payment reminders, and a clear view of what you earned and what you still have to collect.

Nomos is being built in public, one sprint per day. This README describes the project as it stands on `main`, and marks what is still planned.

---

## Contents

- [Why Nomos exists](#why-nomos-exists)
- [What it does](#what-it-does)
- [Technology](#technology)
- [Architecture](#architecture)
  - [The system](#the-system)
  - [The path of a request](#the-path-of-a-request)
  - [Repository layout](#repository-layout)
- [Architecture patterns](#architecture-patterns)
- [Data model](#data-model)
- [Security](#security)
- [Testing and CI](#testing-and-ci)
- [Running it locally](#running-it-locally)
- [Configuration](#configuration)
- [Roadmap](#roadmap)
- [Documentation](#documentation)

---

## Why Nomos exists

An invoice is a legal document. What it must say depends on **where** the company is and **what kind** of company it is:

- A French micro-entrepreneur usually charges no VAT and must print _"TVA non applicable, art. 293 B du CGI"_.
- A SASU charges VAT and must print its SIREN, its RCS city and its share capital.
- An issued invoice can never be edited or deleted. A mistake is corrected with a credit note.
- Invoice numbers must follow each other with no gap and no repeat, even when two invoices are issued at the same second.

Most invoicing tools either target one country and one company type, or leave these rules to the user. Nomos turns them into **data**: a country is a set of rules, a company type only says what differs, and the app applies the result. Adding a country means adding rows, not rewriting the app.

**France comes first, with all 7 company types**: micro-entrepreneur, EI, EURL, SARL, SASU, SAS and SA. Belgium, Morocco and the United States already appear in the app with a "coming soon" page.

## What it does

| Feature                                                                                          | Status                        |
| ------------------------------------------------------------------------------------------------ | ----------------------------- |
| Account creation, sign-in, sessions, brute-force protection                                      | ✅ In place                   |
| Onboarding: country, company type, company details, SIREN lookup in the French national register | ✅ In place                   |
| The rules in force for a company: VAT, mentions, numbering, payment terms, thresholds            | ✅ In place                   |
| Clients: search, archive, SIREN fill-in, one active client per SIREN                             | ✅ In place                   |
| Products and services: prices, units, VAT rates from the rules                                   | ✅ In place                   |
| Phone layout: compact menu, full-screen forms                                                    | ✅ In place                   |
| Quotes and invoices with legal numbering, credit notes, PDF                                      | 🛠 Planned (Sprint 3)          |
| Payments, reminder emails, dashboard                                                             | 🛠 Planned (Sprint 4)          |
| Docker images, deployment to a VPS, load tests                                                   | 🛠 Planned (Sprint 5)          |
| Connect Claude or another AI agent over MCP: read your data, create drafts                       | ✅ `/api/mcp`, OAuth sign-in  |
| Online payments (Stripe), bank connection, accountant export                                     | 🔜 Coming soon page in the UI |
| Belgium, Morocco, United States                                                                  | 🔜 Coming soon page in the UI |

## Technology

Everything is open source and free to run.

| Layer                | Technology                                                  | Why                                                                                                                        |
| -------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Language             | TypeScript 5.9 everywhere                                   | One language from the database schema to the screen, and one set of types shared by web and API.                           |
| Web                  | Next.js 16 (App Router), React 19, CSS Modules              | Server components fetch data with the user's session; client components only where there is interaction. No CSS framework. |
| API                  | NestJS 12 on Fastify 5                                      | Modules, dependency injection and guards from NestJS; the speed of Fastify underneath.                                     |
| Validation           | Zod 4                                                       | The same schemas validate forms in the browser and requests in the API.                                                    |
| Database             | PostgreSQL 17                                               | Row-level security, triggers, exclusion constraints and gapless sequences: the database enforces the rules itself.         |
| Data access          | Drizzle ORM 0.45, drizzle-kit migrations                    | Typed SQL, schema in TypeScript, plain SQL migrations for the parts an ORM can't express (policies, triggers, grants).     |
| Cache, rate limits   | Redis 7, ioredis                                            | Shared rate-limit counters and a cache that fails open: if Redis is down, requests still work.                             |
| Passwords            | Argon2id (`@node-rs/argon2`)                                | The current recommendation for password hashing.                                                                           |
| HTTP hardening       | `@fastify/helmet`, `@fastify/rate-limit`, `@fastify/cookie` | Security headers, per-address and per-session limits, signed-in state in an httpOnly cookie.                               |
| Tests                | Vitest 5, Playwright                                        | Unit, integration on a real PostgreSQL, API end-to-end, and browser tests on the production builds.                        |
| Monorepo             | pnpm workspaces, Turborepo                                  | One repository, cached builds, tasks run in dependency order.                                                              |
| Quality              | ESLint 10 (flat config, typescript-eslint), Prettier        | Lint rules also forbid raw HTML injection (`dangerouslySetInnerHTML`, `innerHTML`, `eval`) in the web app.                 |
| CI                   | GitHub Actions, GitGuardian                                 | Every pull request is linted, type-checked, tested, built, audited and scanned for secrets.                                |
| Delivery _(planned)_ | Docker, Docker Compose, Nginx, Let's Encrypt                | One image per app, deployed to a VPS by GitHub Actions with an SSH key kept in GitHub Secrets.                             |
| Jobs _(planned)_     | BullMQ, a free email tier                                   | Reminder emails and PDFs produced by a worker, so the API stays fast.                                                      |

## Architecture

### The system

Solid lines run today; dashed lines are planned (Nginx arrives with the deployment in Sprint 5).

```mermaid
flowchart LR
  user([Browser]) -->|pages and /api| web[Web<br/>Next.js]
  web -->|forwards /api,<br/>server-side calls with the cookie| api[API<br/>NestJS on Fastify]
  user -.->|HTTPS, in production| nginx[Nginx<br/>TLS, limits]
  nginx -.->|/| web
  nginx -.->|/api| api
  api --> pg[(PostgreSQL<br/>row-level security)]
  api --> redis[(Redis<br/>rate limits, cache)]
  worker[Worker<br/>planned] -.-> redis
  worker -.-> pg
  worker -.-> mail[Email provider]
```

| Part                             | Its job                                                                                                                                  | What it never does                                                    |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| **Web** (`apps/web`)             | Screens and forms. Server components load data from the API with the visitor's cookie; browser calls to `/api` are forwarded to the API. | Hold business rules or talk to the database.                          |
| **API** (`apps/api`)             | Authentication, authorization, business rules, the rules engine.                                                                         | Trust the browser for amounts, numbers, or which company it acts for. |
| **PostgreSQL**                   | The source of truth. Enforces tenant isolation, cross-company references, frozen invoices and unique numbers itself.                     | Rely on the API being bug-free to stay consistent.                    |
| **Redis**                        | Rate-limit counters and a cache of data that rarely changes (rule sets, register lookups).                                               | Hold anything that can't be rebuilt from PostgreSQL.                  |
| **Shared** (`packages/shared`)   | Zod schemas, types, money and numbering helpers, the rules engine. Used by both apps.                                                    | Import anything from an app.                                          |
| **Worker** _(planned, Sprint 4)_ | Reminder emails, PDF rendering, scheduled jobs. Same codebase as the API, separate process.                                              | Serve HTTP.                                                           |

### The path of a request

What happens when a signed-in user saves a client. This is the path in development and CI; in production Nginx sends `/api` straight to the API, without the web hop.

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Web (Next.js proxy)
  participant A as API (NestJS)
  participant P as PostgreSQL
  B->>W: POST /api/v1/companies/:id/clients (cookie, Origin)
  W->>A: forwards /api to API_INTERNAL_URL
  A->>A: Helmet headers, CORS, Origin check
  A->>A: SessionGuard: token hash → active session → user
  A->>A: CompanyGuard: is this user a member of :id?
  A->>A: ZodValidationPipe: shared schema, unknown keys dropped
  A->>P: BEGIN; set_config app.company_id and app.user_id (transaction-local)
  A->>P: INSERT ... (row-level security checks company_id)
  P-->>A: row, or 23505 on a duplicate SIREN
  A->>P: COMMIT
  A-->>W: 201 with the client, or 400 / 401 / 403 / 409
  W-->>B: the same answer
```

Each layer stops a different mistake. `CompanyGuard` is the only membership check: row-level security trusts the company id it approves, which is why it runs before any tenant query. Row-level security then catches a query that forgets its `WHERE company_id`, and a composite foreign key refuses a row that points at another company's data. Rate limits apply where abuse is likely: sign-up, sign-in and the SIREN lookup.

### Repository layout

```
nomos/
├─ apps/
│  ├─ web/                    Next.js app
│  │  └─ src/
│  │     ├─ proxy.ts          per-request CSP nonce, session redirect, /api forwarding
│  │     ├─ app/              routes: sign-in, sign-up, onboarding, (app)/clients, (app)/products, …
│  │     ├─ components/       Button, Field, Panel, Alert, …
│  │     ├─ lib/              API client, amount parsing, formatting, list state
│  │     └─ styles/           design tokens
│  ├─ api/                    NestJS app
│  │  ├─ src/
│  │  │  ├─ config/           environment validated once at boot
│  │  │  ├─ common/           validation pipe, Origin check, cache, Redis, pagination
│  │  │  ├─ database/         Drizzle schema, tenant transactions, sequences, migrations, seed
│  │  │  └─ modules/          auth, companies, reference, rules, clients, products
│  │  ├─ drizzle/             SQL migrations (generated + hand-written security)
│  │  └─ test/                integration and API end-to-end tests
│  └─ e2e/                    Playwright browser tests
├─ packages/
│  └─ shared/                 Zod schemas, money, numbering, rules engine
├─ docs/
│  ├─ architecture.md         the full architecture, with what is built and what is planned
│  └─ adr/                    architecture decision records
├─ .github/workflows/ci.yml   CI pipeline
└─ docker-compose.dev.yml     local PostgreSQL and Redis
```

## Architecture patterns

### Modular monolith, split by business area

The API is one deployable, divided into modules by business area (`auth`, `companies`, `rules`, `clients`, `products`, and later `quotes`, `invoices`, `payments`), not by technical layer. A module owns its routes, its logic and its data access, and other modules use it only through what it exports. One process is simple to run and debug; clear module borders keep the option to split later.

### Controller → service → repository

- **Controller**: reads and validates the request with a shared Zod schema. Nothing else.
- **Service**: the use case, where a module has one (sign-up, onboarding, rules in force): business rules, permissions, orchestration.
- **Repository**: where the module's SQL lives. Every query on tenant data runs inside a tenant-scoped transaction (`withTenant`); global tables (reference data, users, sessions) are queried without one.

Modules that are plain record keeping (clients, products) go from controller straight to repository; a service appears when there is a rule to apply. One exception today: `RulesService` reads `rule_sets` itself, as its only reader.

### One contract shared end to end

`packages/shared` holds the Zod schemas and types for every request and response. The browser validates a form with the same schema the API applies to the request, so the two can't drift apart, and the API drops every key the schema doesn't know (a body can't set its own `id` or `companyId`).

### Rules as data, resolved in layers

The rules for a document come from three scopes, merged from the widest to the narrowest:

```
country (France)  →  region (none in France)  →  company type (SASU)
```

Each scope is a dated row in `rule_sets`. A narrower scope declares only what differs, and can switch off a mention inherited from a wider one. `resolveRules()` performs the merge and is fully unit-tested. A yearly update closes the current period and inserts a new one; the database refuses overlapping periods. An issued document keeps the ids of the rule sets it used and the mentions exactly as printed, so it never changes when the rules do. See [ADR 3](./docs/adr/0003-rules-engine-as-data.md).

### Multi-tenancy enforced by the database

Every company's data lives in the same tables, with a `company_id` on each row. Isolation is enforced three times:

1. **`CompanyGuard`** checks the user's membership before the company id is ever used. It is the only membership check, so it runs before any tenant query.
2. **Row-level security**: the API connects as a restricted role, and every tenant table has a policy on `app.company_id`, set with `set_config(..., true)` inside each transaction. No context means no rows. Pooled connections can't leak a context to the next request.
3. **Composite foreign keys** `(company_id, id)`: a quote can only point at a client of the same company.

Row-level security guards against a query that forgets its company filter; it can't guard against the guard itself, because it trusts the id the guard approved.

A company you don't belong to always answers `403`, whether its id is malformed, unknown or real. A record that isn't in your company answers `404`. Either way, the answer doesn't reveal whether the id exists. See [ADR 2](./docs/adr/0002-postgres-row-level-security.md).

### Invariants guarded by the database, not only by code

- Invoices are created as drafts; once issued, a trigger freezes every field except the status and the amount paid, and only allows legal status changes.
- Document numbers come from a gapless counter updated inside the issuing transaction: a rollback gives the number back, and two issuers wait for each other.
- The audit log is append-only.
- Unique and partial unique indexes back business rules, such as one active client per SIREN.

### Money and rates as integers

Amounts are integer **minor units** (cents) in the database, the API and JSON; rates are integer **basis points** (2000 = 20 %). Prices typed by a person ("1 250,50", "1.250,50") are parsed straight to cents without going through floating-point numbers.

### Lists that stay fast

Client and product lists use **keyset pagination** on `(name, id)` with an opaque cursor, so page 100 costs the same as page 1 and a row added meanwhile never shifts a page. Search matches any part of a name through **trigram indexes** that include the company id.

### Cache that fails open

A small cache service wraps Redis (or memory in development) with `getOrSet`. Rule sets are cached per country, company type and day; register lookups for a day when found and an hour when absent, and never when the register is unavailable. The Redis client fails fast (a command waits at most half a second, nothing is queued while Redis is unreachable): if Redis is down, the app is slower, not broken.

### Configuration validated at boot

The environment is parsed once by a Zod schema when the API starts. A missing or malformed value stops the process with a clear message, instead of failing later on a user's request. Production requires the web origin, the database and Redis.

### Web: server first, strict by default

- Server components load data with the visitor's cookie; client components handle only interaction (forms, search, the detail panel).
- `proxy.ts` (Next.js middleware) creates a nonce for every request and sets a strict Content Security Policy: no inline scripts or styles without it, nothing can frame the app, the browser may only talk to its own origin.
- Every page renders per request: what it shows depends on who is asking.
- Accessibility is part of the components: labelled fields with their errors announced, a detail panel that becomes a modal dialog on small screens (focus kept inside, page behind inert), keyboard access everywhere.

## Data model

The main tables today (simplified):

```mermaid
erDiagram
  countries ||--o{ legal_forms : has
  countries ||--o{ rule_sets : "rules for"
  legal_forms ||--o{ rule_sets : "rules for"
  users ||--o{ memberships : ""
  companies ||--o{ memberships : ""
  users ||--o{ sessions : ""
  companies ||--o{ clients : ""
  companies ||--o{ products : ""
  companies ||--o{ quotes : ""
  companies ||--o{ invoices : ""
  clients ||--o{ quotes : ""
  clients ||--o{ invoices : ""
  invoices ||--o{ invoice_lines : ""
  quotes ||--o{ quote_lines : ""
  invoices ||--o{ payments : ""
  companies ||--o{ document_sequences : ""
  companies ||--o{ audit_log : ""
```

Quotes, invoices, lines, payments, sequences and the audit log are already in the schema, with their security rules and tests; their screens and API routes arrive in Sprints 3 and 4.

## Security

Security is layered so that one mistake doesn't expose data. In short:

- **Passwords**: Argon2id. Sign-in claims an attempt atomically before checking the password, locks the account for 15 minutes after 5 failures, and takes the same time for unknown, locked and real accounts.
- **Sessions**: a random 32-byte token in an httpOnly, SameSite cookie (Secure in production); only its SHA-256 is stored. Sessions end after 30 days, or 7 days without use.
- **Password hashes** can't be read by the API's database role in bulk: it gets one hash for one email through a `SECURITY DEFINER` function.
- **Requests**: Helmet headers, CORS limited to the web origin, an Origin check on every state-changing request, Zod validation, rate limits per address and per session. The API believes `X-Forwarded-For` only from the proxy it is told to trust.
- **Browser**: nonce-based Content Security Policy, no raw HTML injection allowed by lint rules, frame denial, strict referrer and permissions policies, HSTS in production.
- **Data**: tenant isolation by row-level security and composite foreign keys, frozen issued invoices, append-only audit log.
- **Secrets**: never in the repository; every pull request is scanned by GitGuardian. Deployment credentials will live in GitHub Secrets only.

The full table, with what is in place and what is planned, is in [docs/architecture.md](./docs/architecture.md#security-model).

## Testing and CI

| Level              | Tool                         | What it covers                                                                                                      |
| ------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Unit               | Vitest                       | Rules resolution, money, numbering, schemas, environment validation, amount parsing, formatting, CSP.               |
| Integration        | Vitest + real PostgreSQL     | Tenant isolation, cross-company references, frozen invoices, numbering under concurrency, auth, companies, catalog. |
| API end-to-end     | Vitest + Fastify `inject`    | Health, security headers, which proxy is trusted for client addresses.                                              |
| Browser end-to-end | Playwright (desktop + phone) | Sign-up, onboarding, sign-out, clients, products, error display, the phone menu, against the production builds.     |
| Load _(planned)_   | k6                           | Response times and error rates under load.                                                                          |

**150 automated tests** today. Integration tests run with the same restricted database role as production, so they prove the security rules, not just the queries.

Every pull request, and every push to `main`, runs four GitHub Actions jobs in parallel:

- **Verify**: format check, lint and type check for every package; unit and API end-to-end tests; a production build and a smoke test of the compiled API.
- **Database**: integration tests against PostgreSQL 17.
- **Browser tests**: migrate and seed a fresh database, start the API and the web app's standalone server in production mode, run Playwright.
- **Audit**: `pnpm audit --prod --audit-level high`.

Every pull request is also scanned for secrets by the GitGuardian GitHub App. In this project, nothing is merged without a green pipeline and a code review.

## Running it locally

**Requirements**: Node.js 22.12 or newer, pnpm 10, Docker (PostgreSQL and Redis run in containers, so no local `psql` is needed).

```bash
# 1. Install
pnpm install

# 2. Configure, with local values only:
#    - POSTGRES_PASSWORD: any password. Put the same one in DATABASE_MIGRATION_URL (the owner role).
#    - DATABASE_URL: pick a second password for the API's role; step 5 creates that role with it.
cp .env.example .env
set -a; source .env; set +a

# 3. Start PostgreSQL and Redis, and wait until they are healthy
docker compose -f docker-compose.dev.yml up -d --wait

# 4. Build the shared package and the API (the migration and seed scripts run from the build)
pnpm --filter "@nomos/api..." build

# 5. Migrate and seed with the owner role, then create the restricted role the API logs in with
pnpm --filter @nomos/api db:migrate
pnpm --filter @nomos/api db:seed
docker compose -f docker-compose.dev.yml exec postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c "CREATE ROLE nomos_api LOGIN PASSWORD 'the-password-in-DATABASE_URL' IN ROLE nomos_app"

# 6. Run the API (port 4000) and the web app (port 3000) in watch mode
pnpm dev
```

`.env` sets `NODE_ENV=development`, which `next build` refuses. To build everything for production, run `env -u NODE_ENV pnpm build`.

Then open <http://localhost:3000>.

### Useful commands

| Command                                              | What it does                                                                                                                                                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                           | API and web app in watch mode.                                                                                                                                   |
| `pnpm build`                                         | Builds every package in dependency order (with `NODE_ENV` unset).                                                                                                |
| `pnpm lint` / `pnpm typecheck` / `pnpm format:check` | Quality checks, as in CI.                                                                                                                                        |
| `pnpm test`                                          | Unit and API end-to-end tests.                                                                                                                                   |
| `pnpm --filter @nomos/api test:integration`          | Integration tests. Need `@nomos/shared` built and `DATABASE_MIGRATION_URL` pointing at an empty database, as a role allowed to create roles; skipped without it. |
| `pnpm --filter @nomos/e2e e2e`                       | Browser tests against a running app. See [apps/e2e/README.md](./apps/e2e/README.md).                                                                             |
| `pnpm --filter @nomos/api db:generate`               | Generates a migration from changes to the Drizzle schema.                                                                                                        |

## Configuration

The API reads its configuration from environment variables, validated at start-up.

| Variable                                            | Used by      | Meaning                                                                                                                                                         |
| --------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                          | API, web     | `development`, `test` or `production`. Production requires `WEB_ORIGIN`, `DATABASE_URL` and `REDIS_URL`.                                                        |
| `HOST`, `PORT`                                      | API          | Where the API listens (default `0.0.0.0:4000`).                                                                                                                 |
| `WEB_ORIGIN`                                        | API          | The web app's origin, for CORS and the Origin check (e.g. `http://localhost:3000`).                                                                             |
| `TRUST_PROXY`                                       | API          | `false` (default), a hop count, or a comma-separated list of proxy IPs/CIDRs. In production: Nginx's address only (see "Client addresses" in the architecture). |
| `LOG_LEVEL`                                         | API          | `error`, `warn`, `log`, `debug` or `verbose`.                                                                                                                   |
| `DATABASE_URL`                                      | API          | The restricted role, member of `nomos_app`, subject to row-level security. Required in production.                                                              |
| `DATABASE_MIGRATION_URL`                            | API tools    | The owner role, for migrations, seed and integration tests. Never used by the running API.                                                                      |
| `REDIS_URL`                                         | API          | Rate limits and cache. Optional in development (memory is used instead).                                                                                        |
| `SESSION_TTL_DAYS`                                  | API          | Maximum session length (default 30).                                                                                                                            |
| `SESSION_IDLE_DAYS`                                 | API          | Sessions end after this many days without use (default 7).                                                                                                      |
| `API_INTERNAL_URL`                                  | Web          | Where the web server reaches the API (default `http://127.0.0.1:4000`).                                                                                         |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Local Docker | The local database and its owner for `docker-compose.dev.yml`. The password is required.                                                                        |

## Roadmap

| Sprint | Theme                  | Status                                                        |
| ------ | ---------------------- | ------------------------------------------------------------- |
| 0      | Foundations            | ✅ Monorepo, database, rules engine, architecture, design     |
| 1      | Accounts and companies | ✅ Auth, onboarding, SIREN lookup, app shell                  |
| 2      | Clients and products   | ✅ Catalog, phone layout, browser tests in CI                 |
| 3      | Quotes and invoices    | 🛠 Legal numbering, credit notes, PDF, invoice editor          |
| 4      | Getting paid           | 🛠 Payments, reminder emails, dashboard, worker                |
| 5      | Production             | 🛠 Security review, load tests, Docker, Nginx, deploy to a VPS |

## Documentation

- [Architecture](./docs/architecture.md): the full picture, with what is built and what is planned.
- [Decision records](./docs/adr/README.md): the choices with real trade-offs, and why they were made.
- [Browser tests](./apps/e2e/README.md): how the Playwright suite runs.

## License

All rights reserved.
