# 2. Tenant isolation with PostgreSQL row-level security

**Status:** accepted, Sprint 0

## Context

Every company's quotes, invoices and clients must stay invisible to every other company. A single forgotten `WHERE company_id = ...` in the API would leak data.

## Decision

- Every tenant table carries `company_id` and has a row-level security policy on it, forced even for the table owner.
- The API logs in as its own role, member of the restricted group role `nomos_app`, and sets `app.company_id` and `app.user_id` per transaction with `set_config(..., true)`.
- Parent tables have `UNIQUE (company_id, id)`, and every reference is a composite foreign key, so a row cannot point at another company's row even when the id is known.

Deliberately not tenant-scoped: the reference tables (`countries`, `regions`, `legal_forms`, `rule_sets`, read-only for the app) and `users` (sign-in happens before any tenant exists; direct access to password hashes will move behind a `SECURITY DEFINER` function in Sprint 1).

## Why

- Isolation holds even if the API has a bug, and is proven by integration tests that run as the restricted role.
- Transaction-local settings cannot leak to another request through the connection pool.
- A missing context means no rows, so mistakes fail closed.

## Trade-offs

- Every query must run inside `withTenant()`.
- The database trusts the company id the API sets, so the API must always check membership before setting it.
- Reports across all companies (admin tools) need a separate role with `BYPASSRLS`, used outside the request path.
