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
  api --> redis[(Redis<br/>rate limits, cache; queues planned)]
  worker[Worker<br/>BullMQ jobs] -.-> redis
  worker -.-> pg
  worker -.->|SMTP / API| mail[Email provider]
```

| Part                                                    | Job                                                                                                                                     | Never does                                           | Status                                                                                                                        |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Web** (`apps/web`)                                    | Screens, forms, the invoice preview. Server components call the API with the user's session cookie.                                     | Hold business rules or talk to the database.         | Sign-in, onboarding, clients and products in place. Invoices planned (Sprints 3-4).                                           |
| **API** (`apps/api`)                                    | Authentication, authorization, business rules, the rules engine, PDF generation.                                                        | Trust the client for amounts, numbers or tenant.     | Auth, companies, rules, clients, products, quotes, invoices and credit notes in place. PDF in Sprint 3, payments in Sprint 4. |
| **Worker** (same codebase as the API, separate process) | Reminder emails, PDF rendering for emails, scheduled jobs.                                                                              | Serve HTTP.                                          | Planned (Sprint 4).                                                                                                           |
| **PostgreSQL**                                          | The source of truth. Enforces tenant isolation, cross-tenant references, immutability of issued invoices and unique numbers on its own. | Depend on the API being bug-free to stay consistent. | In place.                                                                                                                     |
| **Redis**                                               | Cache for rule sets and register lookups, rate-limit counters, later job queues. Sessions live in PostgreSQL.                           | Hold anything that can't be rebuilt from PostgreSQL. | Rate limits and cache in place. Job queues planned (Sprint 4).                                                                |
| **Shared** (`packages/shared`)                          | Zod schemas, money and numbering helpers, the rules engine contract. Used by web and API.                                               | Import anything from an app.                         | In place.                                                                                                                     |

## Client addresses

Rate limits count per client address, so the API must know who is really asking. In production the VPS's `reverse-proxy`
container (Nginx, shared with the other apps on the server) sends requests to Nomos over the `web` Docker network:

- Nginx sends `/api` (`location ^~ /api`) straight to the API and everything else to the web app. It sets
  `X-Forwarded-For` to `$remote_addr`, replacing whatever the client sent rather than appending to it.
- `TRUST_PROXY` is the `web` network's subnet, read from Docker at each deploy: the reverse proxy's address there can
  change when it restarts (trusting only that address would then put every visitor in one rate-limit bucket,
  silently). The cost: a compromised neighbour on `web` could fake client addresses to dodge per-IP limits; it can
  reach the API anyway, and per-account lockout still applies. If `web` is recreated with a new subnet, limits share
  one bucket until the next deploy fixes it; the check after each deploy also tests that two addresses get two buckets. Never a hop
  count, never `true`: a client could then write its own address first and pick a fresh one for every request.
- Postgres and Redis publish no port at all, and the API and web app only on `127.0.0.1`. Docker's published ports
  bypass the host firewall, so anything published on `0.0.0.0` would be on the internet.
- The web app also forwards `/api` (that is how development and CI reach the API), passing `X-Forwarded-For` through
  unchanged. Nginx never sends `/api` to the web app, so in production that path is not used, and the web app is never
  a trusted hop.
- `apps/api/test/proxy.e2e.test.ts` checks that the header is ignored from anyone but the trusted proxy, and that a
  forged address written before the real one changes nothing. After each deploy, a smoke test checks that a flood
  from one machine is limited whatever `X-Forwarded-For` it sends.

## Inside the API

_`auth`, `companies`, `rules`, `reference`, `clients`, `products` and `documents` exist today; the other modules are planned._

The API is split by business area, not by technical layer. Each module owns its routes, its use cases and its data access, and talks to other modules through their public service only.

```
apps/api/src/
  config/          env validation, loaded once at boot
  database/        schema, migrations, tenant-scoped transactions, seed
  modules/
    auth/          sign-up, sign-in, sessions, lockout
    companies/     onboarding, company profile, members
    rules/         resolves the rules in force for a company on a date
    clients/       who the company bills: search, archive, one active client per SIREN
    products/      the catalogue of prices and VAT rates that invoice lines copy
    documents/     quotes, invoices and credit notes: drafts, issuing, legal numbering, frozen mentions
    payments/
    reminders/     schedules and sends reminder emails (worker)
    dashboard/
  common/          guards, filters, interceptors shared by all modules
```

Inside a module, code follows the same steps:

1. **Controller**: parses and validates the request with a Zod schema, nothing else.
2. **Service**, when the module has a use case (sign-up, onboarding, rules in force): checks permissions, applies business rules, orchestrates. Plain record keeping (clients, products) goes from controller to repository.
3. **Repository**: where the module's SQL lives (through Drizzle). Every query on tenant data runs in a tenant-scoped transaction; global tables (reference data, users, sessions) are queried without one. `RulesService` reads `rule_sets` itself, as its only reader.

This keeps every rule in one place, makes services testable with a fake repository, and lets a module be replaced without touching the others.

## The rules engine

The rules for a document come from three scopes, merged from the widest to the narrowest:

```
country (France)  →  region (none in France)  →  company type (SASU)
```

Each scope is a row in `rule_sets` with a validity period. A narrower scope only declares what differs: the SASU row lists the extra required company fields, the micro-entrepreneur row switches VAT off and adds the `art. 293 B du CGI` mention. `resolveRules()` in `packages/shared` does the merge and is covered by unit tests.

- **Adding a country** = inserting rows. No application code change. Today rule sets are seeded from `seed/france.ts`, so a new country ships with a deploy; an admin write path that validates rule sets is planned.
- **A yearly update** = closing the current period (`valid_to`) and inserting a new one. Old periods are never edited, and the database refuses overlapping periods.
- **An issued document** stores the ids of the rule sets it used, the mentions exactly as printed and both parties as they were, so it never changes when the rules, the company or the client do. Sent quotes are frozen the same way, by a trigger like invoices.

Countries not built yet (Belgium, Morocco, the US) exist as rows with `is_available = false`. The web shows them with a "coming soon" page.

## Security model

Security is layered so that one mistake does not expose data.

| Layer             | Protection                                                                                                                                                                                                                                                                                                                                                   | Status                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| **Edge**          | Nginx terminates TLS, enforces HSTS, limits request rates and body size.                                                                                                                                                                                                                                                                                     | Planned (Sprint 5).                     |
| **Web**           | Baseline headers: nosniff, frame deny, referrer and permissions policies, HSTS in production.                                                                                                                                                                                                                                                                | In place.                               |
| **Web**           | Strict Content Security Policy with nonces, no `dangerouslySetInnerHTML`, httpOnly + Secure + SameSite cookies, Origin check on every mutation.                                                                                                                                                                                                              | In place.                               |
| **API**           | Env validated once at boot, Helmet headers, CORS limited to the web origin, 1 MB body limit, trusted proxies explicit (none by default).                                                                                                                                                                                                                     | In place.                               |
| **API**           | Zod validation on every input, Argon2id passwords, account lockout, Redis-backed rate limits.                                                                                                                                                                                                                                                                | In place.                               |
| **Authorization** | Every request resolves the user and checks their membership in the company before setting the tenant context. Per-role limits come with team invitations.                                                                                                                                                                                                    | In place.                               |
| **Database**      | The API logs in as its own role, member of `nomos_app`. Row-level security filters every tenant table on `app.company_id`, set per transaction; missing context returns no rows. Composite foreign keys stop a row from pointing at another company's data. Invoices start as drafts, issued invoices are frozen by a trigger, the audit log is append-only. | In place, covered by integration tests. |
| **Secrets**       | Never in the repository; every pull request is scanned by the GitGuardian app.                                                                                                                                                                                                                                                                               | In place.                               |
| **Secrets**       | Bank details encrypted by the API (AES-256-GCM) before storage.                                                                                                                                                                                                                                                                                              | Planned (Sprint 3).                     |

### Production safeguards

- **Session cookie:** `__Host-nomos_session` in production. The browser accepts it only over HTTPS, for path `/`
  and this exact host, so no other app or subdomain on the server can set or overwrite it.
- **Startup checks:** the API and the worker refuse to start in production when `DATABASE_URL` connects as a
  superuser or a `BYPASSRLS` role, since row-level security would not apply to them. Both load the PDF fonts at
  startup, so a missing font stops the boot, not the first invoice. The API waits up to 5 s for Redis before serving,
  so rate limits are on from the first request.
- **Logs:** a failed query is logged as its PostgreSQL code, constraint and table, never with its SQL text or
  parameters, which hold client names, addresses and emails. Provider errors have credentials masked.
- **Email:** at most 30 reminder emails per company in 24 hours, 5 in a company's first week, checked in the same
  transaction as the claim, under a per-company lock so parallel requests can't pass it together. Failed sends
  don't count; once the provider reports bounces, they should. Reminders go out under Nomos's sender to addresses users type, so without a cap one new
  account could mass-mail strangers.
- **Register lookups:** 20 a minute per session and 50 a day per account. Signing in again gives a new session,
  not a new allowance.

### Email links

Verification and unlock links are single-use tokens, 256 bits, stored only as their SHA-256. A link is used in one
statement, so two clicks can't both succeed. Links last 24 hours (verify) and 1 hour (unlock). The page a link opens
uses the token only when the person clicks, so mail scanners that open every link can't spend it.

- At sign-up, a verification email goes out without holding the answer. A user can ask for 3 an hour in all.
- When an account locks after 5 wrong passwords, the owner gets an unlock link. The email is sent in the background,
  so the answer takes the same time as any other failed sign-in.
- Reminder emails go out only for companies whose owner has confirmed their email, and their reply-to is that
  confirmed address, never an address typed into a form.

Still accepted: sign-up answers 409 when an email is taken. Hiding it means not signing in at sign-up (the session
would come with the confirmation link), which would lock everyone out on a server without email. It is limited to
5 attempts a minute per address.

### Account emails and links

- Sign-up doesn't prove the address, so no account email carries the account's name: anyone could otherwise put
  their own text in an email Nomos sends to a stranger. Every email greets with "Hello,".
- An email change sends a "This wasn't me" link to the old address, valid 7 days. It restores the old address, sets a
  new password, signs out every session and cancels pending links. Whoever holds the account can't cancel it, and the
  old address stays reserved while it is open. The trade-off, chosen on purpose: for those 7 days the old address can
  take the account back even after a legitimate change (an old work mailbox that someone else now reads). A stolen
  account is the worse outcome.
- Limits: 600 changes per session in 10 minutes (signing out is never refused), at most 10 companies owned per
  account (counted under a per-user lock), and a daily purge of sessions and links that ended more than 30 days ago.

### Roles

Owners and admins change what is printed on documents and how VAT is charged (company details, business structure,
reminder settings); only the owner starts a new company from one. Members can work with documents and payments. No
invitation flow exists yet, so no account is a member today. Before invitations ship, decide whether reversing a
payment and issuing a credit note should need an owner or an admin.

## Money, numbers and dates

- **Money** is an integer number of minor units (cents) everywhere: database, API, JSON. Never floats.
- **Rates** (VAT, discounts, contributions) are integer basis points: 2000 = 20 %.
- **Issue dates** are today's date in the company's country (`countries.time_zone`), not the server's: an invoice issued at 00:30 in Paris on 1 January is dated 1 January.
- **Totals** come from one function in `packages/shared` (`computeTotals`), used by the editor's preview and by the API, which never trusts amounts sent by the browser. VAT is computed per rate on the sum of the lines at that rate, as printed.
- **VAT regime** is frozen when a document leaves draft (`vat_charged`): a draft keeps the rates the user typed, and the lines are repriced with the regime of the issue day. A credit note always uses the regime of its invoice.
- **Credit notes** stay with the client of their invoice, print its client snapshot, only credit rates the invoice charged, and never more base per rate than what is left to credit. Each document stores its VAT per rate as printed (`vat_by_rate`): the note that uses up the base left at a rate takes exactly the VAT left, so an invoice credited in parts adds up to zero to the cent. A credit note asked for without lines credits what is left. A fully credited unpaid invoice is cancelled.
- **Checks before numbers**: every legal check (mentions, identifiers, payment term cap) runs before the number is taken, so a refused issue never consumes one.
- **Document numbers** come from a gapless sequence (`nextSequenceValue`) that the API takes inside the transaction that issues the document. A rollback returns the number, concurrent issuers wait for each other. The database guarantees a number is unique per company.
- **Dates** that are legal facts (issue date, due date, the day a payment was received) are `date`; system events (issued at, created at) are `timestamptz`.

## Payments

- **What is owed** is the total, less issued credit notes, less payments. A payment can never exceed it or be dated in the future (in the company's time zone). It may be dated before the invoice, since clients often pay at order or on delivery, but not more than a year before. The invoice row is locked while a payment is written, so two payments at once can't overpay it.
- **Unalterable**: a payment is never deleted or edited; a database trigger refuses both, even for the owner role, and the application role has no UPDATE or DELETE grant on the table. A mistake is corrected by a reversal: a row for the opposite amount that points to the payment it cancels, with a reason and its author. The trigger checks that a reversal cancels exactly one payment of the same invoice. A reversal is dated the day it is made, not the date of the payment it cancels, so exports and reports see when the correction happened. `amount_paid_minor` on the invoice is the sum of its payment rows; it is written in the same locked transaction, and a test checks it against the sum. French rules require payment records to be unalterable for VAT-registered businesses selling to individuals (art. 286 I 3° bis CGI). Nomos does not yet produce the daily, monthly and yearly closings of certified cash-register software: payment recording is presented as follow-up of what has been paid.
- **Status** comes from one function (`settle.ts`), used after a payment, after a reversal and after a credit note: issued, partially paid, paid, or cancelled when nothing is owed and nothing is paid. A unit test checks every result against the moves the database guard allows.
- **Refund owed**: paid more than what is owed after credit notes shows as `refundDueMinor`.
- **Drafts edited in two places**: each save bumps an integer `version`; a save sent with `If-Match` and an older version gets 409 instead of overwriting.
- **Service date**: optional on an invoice (not a credit note), frozen at issue, printed when it differs from the issue date.

## Reminders and the background worker

- **A separate process** (`dist/worker.js`, `start:worker`), sharing the API's code and database, not its HTTP server. BullMQ on the Redis the API already uses runs the scan on a schedule (`REMINDER_SCAN_CRON`, five past every hour by default). The job scheduler has a fixed id, so one schedule exists however many workers start. SIGTERM finishes the current job, then stops.
- **Off until the company turns it on**: emails go to its clients in its name. Owners and admins choose up to four steps (days after the due date, and a tone: friendly, firm, final).
- **Finding what is due across companies** goes through two `SECURITY DEFINER` functions, `reminder_candidates(now)` (ids and days late only, in each company's time zone) and `fail_stale_reminders(before)`. They are owned by `nomos_reminders`, a role that can't log in, isn't a superuser and can't bypass row-level security; nobody else can become it. It has its own narrow policies and column grants: read the few columns the functions use, and turn a reminder from "sending" into "failed". So reminders work whatever the database owner is, and no other code gains cross-company access. A test checks the owner's attributes, and every scan in the tests runs through it.
- **Never twice**: before an email goes out, its row is inserted and committed; a unique index on (invoice, step) means one step of one invoice is claimed once, whatever runs at the same time. A claim never confirmed within an hour (the worker stopped mid-send) is marked failed, never resent. A reminder sent by hand is limited to one a day per invoice, checked with the invoice locked, so a double click sends one email.
- **Append-only history**: a trigger lets a reminder move only from "sending" to "sent" or "failed"; nothing is rewritten or deleted.
- **Never for a paid invoice**: the invoice is locked and read again, in the same transaction and on one connection, right before the claim. A payment recorded at that moment either lands first (no reminder) or waits for the claim.
- **Only the latest step due** goes out: a company turning reminders on for an old invoice doesn't send three emails at once.
- **Honest outcomes**: sent (the provider accepted it), failed (the provider refused it; the reason is kept, without credentials), not sent (no email provider set up). A step recorded as not sent is used up: setting up email later sends the next step due, not the ones already recorded. A client with no email address is skipped and checked again at the next scan. SMTP connections time out within a minute, so a stuck provider can't hold the scan.
- **The email**: in the language of the company's country, from `MAIL_FROM` with the company's name ("Studio via Nomos"), replies going to the company's email, the invoice PDF attached; firmer tones quote the late-payment terms the invoice printed. The subject counts what the client actually received ("Deuxième rappel" only if one went out before).
- **By hand**: "send a reminder now" from the invoice, at most once a day per invoice.

## Home dashboard

- `GET /companies/:id/overview` computes, in SQL inside the company's tenant context and for its calendar year in its time zone: payments received (month by month, reversals deducted), invoiced before VAT (credit notes deducted), what is still owed on issued invoices (total minus issued credit notes minus payments, as everywhere else), and what is overdue, most late first.
- **Ceilings**: the yearly thresholds the company's rules define (micro-enterprise ceilings, VAT franchise) are measured against the payments received this year. The screen calls it an estimate to watch, not a tax statement.
- Charts and gauges are SVG, drawn on the server: no client script, and no inline styles, which the CSP forbids.

## Documents as PDF

- **Source of truth**: a PDF is rendered from the document as the API returns it. An issued one prints its frozen parties, mentions and per-rate VAT (`vat_by_rate`, the legal amount), so a reprint is identical. Drafts carry a "BROUILLON" watermark and no number.
- **Language**: the document follows the law of its country, so a French company's documents are in French; labels live in one table per language.
- **Font**: Instrument Sans with its latin and latin-ext subsets merged (`apps/api/assets/fonts`, built by `scripts/build-fonts.py`, SIL Open Font License), so names in Polish, Czech, Romanian or Turkish print as written. A character the font lacks prints as its plain form ("½" → "1/2") or a visible "?", and is logged; nothing is dropped silently. The Docker image must ship `assets/`.
- **Layout**: a row is as tall as its tallest cell; amounts never wrap, they shrink to fit; page numbers on every page when there is more than one.
- **Credit notes** print their amounts as positive under the title "AVOIR", with the number of the invoice they correct.
- **Delivery**: `Cache-Control: private, no-store`, a file name made only of `[A-Za-z0-9._-]`, and 30 renders a minute per session.

## Performance

- Every tenant query path is indexed: lists by company (status, due date, issue date, name, newest first), lines by
  their parent, payments by invoice and by date. Measured on 50 000 invoices and payments (one company with 30 000):
  the invoices list went from 15 ms to 0,2 ms for the large company with its (company, created at, id) index, at any
  page; every home-page query stays under a millisecond for a typical company.
- Rule sets change a few times a year: they are cached per country, company type and day.
- Invoice and quote lists page by keyset (created at to the microsecond, id), newest first; client and product lists
  by (name, id), with trigram search. Page 100 costs the same as page 1.
- Load tests (k6): in CI on every pull request against the production stack (50 people, API p95 under 300 ms), and
  on the live site on demand (Actions › "Live check": 10 visitors, read-only, public pages only).
- Page weight, compressed, first visit: about 270 KB for sign-in and the home page (JS 145 to 180 KB, of which React
  and Next are 117 KB; fonts 69 KB, two weights of one family), about 320 KB for the invoice editor. Zod (36 KB)
  ships to the browser on purpose: the forms validate with the same schemas as the API.
- Redis runs with an 80 MB limit and noeviction (BullMQ needs it). The worker checks it every 10 minutes and alerts
  past 80 % (log, and email to OPS_ALERT_EMAIL at most every 6 hours). The check runs on a plain timer, not a BullMQ
  job, because a full Redis stops BullMQ's schedule; when Redis refuses the cooldown write the email goes out anyway,
  and a failed send frees the cooldown for the next check.

## Connecting AI apps (MCP)

Claude and other agents connect through the Model Context Protocol at `/api/mcp` (Streamable HTTP, stateless).
Every request carries a bearer token and gets a fresh server bound to that token's user.

- **Sign-in:** OAuth 2.1, served by Nomos itself. Discovery documents at `/.well-known/oauth-authorization-server`
  and `/.well-known/oauth-protected-resource` (served by the web app from the API, since nginx sends only `/api` to
  the API). Open dynamic registration (RFC 7591), public clients only, PKCE S256 required, tokens bound to the MCP
  endpoint (RFC 8707). Redirects must be https, or http on localhost.
- **Metadata documents:** an app may use an https URL as its client id, publishing its name and redirects there.
  Nomos fetches it (https and port 443 only, a host name, every resolved address public, connecting to the checked
  address, no redirects, 5 s, 16 KB), refreshes it daily, and applies the same name rules. A document on claude.ai
  or claude.com is not enough to be verified: only the exact documents Anthropic publishes are (Claude Code's
  today), since claude.ai also serves content its users publish. One fetch per document at a time, refreshed daily;
  a document that can't be refreshed keeps working for a week from its last good copy.
- **Redirects:** must match a registered one exactly, except loopback (`http://localhost`, `127.0.0.1`, `[::1]`),
  which matches on any port with the same path (RFC 8252): Claude Code publishes its address without a port and
  listens on a random one.
- **Consent:** `/oauth/authorize` in the web app. A signed-out visitor signs in and comes back to the same request;
  sign-in only ever returns to that page. Unknown apps or unregistered redirects get an error page, never a redirect.
  The page leads with where the app sends people back, not with the name it chose; apps that don't return to
  claude.ai, claude.com or this computer are labelled "Unverified app". Names with "Nomos" are refused, and
  "Claude" or "Anthropic" only for apps that return to Claude or to this computer (Claude Code signs in through a
  loopback address).
- **Tokens:** access tokens live 1 hour, refresh tokens 30 days and rotate on use. Codes and refresh tokens are
  single use: a second use revokes the whole grant. Only SHA-256 hashes are stored.
- **Ending a connection:** "Connected AI apps" on the profile page, the RFC 7009 revoke endpoint, or anything that
  signs out other browsers (password change, reset, "Sign out everywhere else", "This wasn't me"). They all
  go through one helper, so a new recovery path can't forget the apps.
- **Tools:** read companies, the money overview, invoices, quotes, clients and products; create draft quotes and
  draft invoices. Nothing issues, sends, deletes or records a payment: those stay in the app. Each call goes
  through the same membership check and services as the web app, so row-level security and the rules apply.
  Errors the agent sees are written for it; anything unexpected is logged and answered with a generic sentence.
- **Activity:** every change an app makes (clients, products, drafts) is noted with a sentence and the page to
  open, and shown under its name on the profile page. Disconnected apps stay listed 30 days, so what they did stays
  visible; notes older than 90 days are dropped.
- **Limits:** 300 calls per connection per 10 minutes, 10 registrations per address per hour, 60 token requests per
  address per minute. Apps nobody approved within a day are deleted by the daily purge, with expired tokens.

## Testing

| Level              | Tool                     | What it proves                                                                                  | Status              |
| ------------------ | ------------------------ | ----------------------------------------------------------------------------------------------- | ------------------- |
| Unit               | Vitest                   | Rules resolution, money, numbering, env validation; services with fake repositories later.      | In place.           |
| Integration        | Vitest + real PostgreSQL | Tenant isolation, immutability, gapless numbering, issuing rules, credit note caps, migrations. | In place, CI job.   |
| API end-to-end     | Vitest + Fastify inject  | Health, security headers and 404 today; routes, validation and auth as they arrive.             | In place, growing.  |
| Browser end-to-end | Playwright               | Sign-up, onboarding, clients, products and the phone menu, on the production builds, in CI.     | In place.           |
| Load               | k6                       | Response times and error rates under load.                                                      | Planned (Sprint 5). |

Every pull request runs lint, type checks, the automated tests, a build, a smoke test of the compiled API and a dependency audit in GitHub Actions, and is scanned for secrets by the GitGuardian app.

## Delivery

Two images: the API (also run as the worker and the one-shot `migrate` service) and the web app. CI builds both on
every pull request, starts the production compose stack, walks a user through to a PDF and runs a k6 load test.
After CI passes on `main`, `.github/workflows/deploy.yml` pushes the images to GitHub's registry, tagged with the
commit, and runs `deploy/deploy.sh` on the VPS over SSH. It rolls back to the previous images if the new ones don't
report healthy.

The VPS hosts other apps behind one `reverse-proxy` container. Nomos joins its shared `web` network with
`nomos-api` and `nomos-web` only; the database, Redis and the worker stay on Nomos's own network. The deploy changes
nothing outside `~/nomos` except reloading the proxy after `nginx -t` passes. The proxy's site file and the
certificate are a one-time setup by hand (`deploy/README.md`).

Secrets: GitHub holds the SSH key only. Database and Redis passwords are generated on the server, in its `.env`,
and never leave it. The server pulls images with the deploy job's own short-lived token.
