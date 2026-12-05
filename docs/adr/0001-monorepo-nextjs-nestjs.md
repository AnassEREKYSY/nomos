# 1. Monorepo with Next.js, NestJS and a shared package

**Status:** accepted, Sprint 0

## Context

Nomos has a web front end, an API and a background worker. They share validation rules, money handling and the rules engine contract. One developer maintains it.

## Decision

- One repository with pnpm workspaces and Turborepo.
- `apps/web` in Next.js (App Router), `apps/api` in NestJS on the Fastify adapter, `packages/shared` for code both sides use.
- TypeScript everywhere, strict mode.

## Why

- Shared Zod schemas give one source of truth for validation on both sides.
- NestJS gives modules, dependency injection and guards, which keep a growing API structured and testable. Fastify is faster than Express and has first-class schema support.
- A separate API (instead of Next.js route handlers) keeps business rules out of the UI layer and lets the worker reuse the same code.

## Trade-offs

- Two Node processes to run and deploy instead of one.
- The API is CommonJS (decorators, NestJS tooling) and the shared package is ESM. Node 22.12+ loads ESM from CommonJS, so the minimum Node version is pinned.
