# Nomos architecture

Nomos writes quotes and invoices that follow the rules of a country and a company type. This page explains how the system is put together and why. Decisions with real trade-offs live in [`docs/adr`](./adr).

Nomos is built in one-day sprints, so this page describes the target and marks what exists today:

- **In place**: merged or in an open pull request, with tests.
- **Planned (Sprint N)**: designed, not built yet.

## The system at a glance

Solid lines exist today, dashed lines are planned.

```mermaid
flowchart LR
  user([Browser]) -.->|HTTPS| nginx[Nginx<br/>TLS, rate limits]
  nginx -.->|/| web[Web<br/>Next.js]
  nginx -.->|/api| api[API<br/>NestJS on Fastify]
  web -.->|server-side calls| api
  api --> pg[(PostgreSQL<br/>row-level security)]
  api -.-> redis[(Redis<br/>cache, sessions, queues)]
  worker[Worker<br/>BullMQ jobs] -.-> redis
  worker -.-> pg
  worker -.->|SMTP / API| mail[Email provider]
```

| Part                                                    | Job                                                                                                 | Never does                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Web** (`apps/web`)                                    | Screens, forms, the invoice preview. Server components call the API with the user's session cookie. | Hold business rules or talk to the database.         |
| **API** (`apps/api`)                                    | Authentication, authorization, business rules, the rules engine, PDF generation.                    | Trust the client for amounts, numbers or tenant.     |
| **Worker** (same codebase as the API, separate process) | Reminder emails, PDF rendering for emails, scheduled jobs.                                          | Serve HTTP.                                          |
| **PostgreSQL**                                          | The source of truth. Enforces tenant isolation, immutability and numbering on its own.              | Depend on the API being bug-free to stay consistent. |
| **Redis**                                               | Cache for rule sets and dashboards, sessions, rate-limit counters, job queues.                      | Hold anything that can't be rebuilt from PostgreSQL. |
| **Shared** (`packages/shared`)                          | Zod schemas, money and numbering helpers, the rules engine contract. Used by web and API.           | Import anything from an app.                         |

## Inside the API

_Planned layout (Sprint 1 onward). Today the API has `config/`, `database/` and a health check._

The API is split by business area, not by technical layer. Each module owns its routes, its use cases and its data access, and talks to other modules through their public service only.

```
apps/api/src/
  config/          env validation, loaded once at boot
  database/        schema, migrations, tenant-scoped transactions, seed
  modules/
    auth/          sign-up, sign-in, sessions, lockout
    companies/     onboarding, company profile, members
    rules/         resolves the rules in force for a company on a date
    clients/
    products/
    quotes/
    invoices/      drafts, issuing, credit notes, PDF
    payments/
    reminders/     schedules and sends reminder emails (worker)
    dashboard/
  common/          guards, filters, interceptors shared by all modules
```

Inside a module, code follows the same three steps:

1. **Controller**: parses and validates the request with a Zod schema, nothing else.
2. **Service**: the use case. Checks permissions, applies business rules, opens one tenant-scoped transaction.
3. **Repository**: the only place that writes SQL (through Drizzle) for that module.

This keeps every rule in one place, makes services testable with a fake repository, and lets a module be replaced without touching the others.

## The rules engine

The rules for a document come from three scopes, merged from the widest to the narrowest:

```
country (France)  →  region (none in France)  →  company type (SASU)
```

Each scope is a row in `rule_sets` with a validity period. A narrower scope only declares what differs: the SASU row lists the extra required company fields, the micro-entrepreneur row switches VAT off and adds the `art. 293 B du CGI` mention. `resolveRules()` in `packages/shared` does the merge and is covered by unit tests.

- **Adding a country** = inserting rows. No application code change. Today rule sets are seeded from `seed/france.ts`, so a new country ships with a deploy; an admin write path that validates rule sets is planned.
- **A yearly update** = closing the current period (`valid_to`) and inserting a new one. Old periods are never edited, and the database refuses overlapping periods.
- **An issued document** stores the ids of the rule sets it used and the mentions exactly as printed, so it never changes when the rules do.

Countries not built yet (Belgium, Morocco, the US) exist as rows with `is_available = false`. The web shows them with a "coming soon" page.

## Security model

Security is layered so that one mistake does not expose data.

| Layer             | Protection                                                                                                                                                                                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Edge**          | Nginx terminates TLS, enforces HSTS, limits request rates and body size.                                                                                                                                                                                                                                                        |
| **Web**           | Strict Content Security Policy with nonces, no `dangerouslySetInnerHTML`, React escaping, httpOnly + Secure + SameSite cookies, CSRF token on every mutation.                                                                                                                                                                   |
| **API**           | Env validated at boot, Helmet headers, CORS limited to the web origin, Zod validation on every input, Argon2id passwords, account lockout, Redis-backed rate limits, trusted proxies explicit.                                                                                                                                  |
| **Authorization** | Every request resolves the user and checks their membership and role in the company before anything else.                                                                                                                                                                                                                       |
| **Database**      | The API connects as a restricted role (`nomos_app`). Row-level security filters every tenant table on `app.company_id`, set per transaction. Missing context returns no rows. Composite foreign keys stop a row from pointing at another company's data. Issued invoices are frozen by a trigger, the audit log is append-only. |
| **Secrets**       | Never in the repository. Bank details are encrypted by the API (AES-256-GCM) before storage.                                                                                                                                                                                                                                    |

## Money, numbers and dates

- **Money** is an integer number of minor units (cents) everywhere: database, API, JSON. Never floats.
- **Rates** (VAT, discounts, contributions) are integer basis points: 2000 = 20 %.
- **Document numbers** come from a gapless sequence (`nextSequenceValue`) that the API takes inside the transaction that issues the document. A rollback returns the number, concurrent issuers wait for each other. The database guarantees a number is unique per company.
- **Dates** that are legal facts (issue date, due date, the day a payment was received) are `date`; system events (issued at, created at) are `timestamptz`.

## Performance

- Every tenant query path is indexed: lists by company (status, due date, issue date, name), lines by their parent, payments by invoice. _In place._
- Rule sets change a few times a year: they will be cached in Redis and invalidated on write. _Planned (Sprint 1)._
- Dashboard figures computed in SQL and cached briefly per company. _Planned (Sprint 4)._
- PDFs and emails produced by the worker, so the API answers fast. _Planned (Sprint 4)._
- Load tests (k6) against the main paths before release. _Planned (Sprint 5)._

## Testing

| Level              | Tool                     | What it proves                                                           |
| ------------------ | ------------------------ | ------------------------------------------------------------------------ |
| Unit               | Vitest                   | Rules resolution, money, numbering, services with fake repositories.     |
| Integration        | Vitest + real PostgreSQL | Tenant isolation, immutability, numbering under concurrency, migrations. |
| API end-to-end     | Vitest + Fastify inject  | Routes, validation, auth, security headers.                              |
| Browser end-to-end | Playwright               | Main user journeys in a real browser.                                    |
| Load               | k6                       | Response times and error rates under load.                               |

Every pull request runs lint, type checks, all automated tests, a build, a smoke test of the compiled API, a dependency audit and a secret scan.

## Delivery

_Planned (Sprint 5)._

Each app ships as its own Docker image. Docker Compose runs Nginx, web, API, worker, PostgreSQL and Redis on the VPS. GitHub Actions builds the images on every merge to `main`, runs migrations with the owner role, then restarts the services. Deploy credentials live in GitHub Secrets only.
