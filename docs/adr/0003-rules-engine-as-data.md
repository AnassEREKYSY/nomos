# 3. Country and company-type rules stored as data

**Status:** accepted, Sprint 0

## Context

Legal mentions, VAT treatment, numbering and thresholds differ by country and by company type, and change over time. The product must add countries without rewriting the app.

## Decision

- Rules are JSON documents in `rule_sets`, validated by a Zod schema (`RuleSetData`) in `packages/shared`.
- Each row has a scope (country, optional region, optional legal form) and a validity period. Periods of one scope cannot overlap (exclusion constraint).
- `resolveRules()` merges country, region and legal form layers. A narrower layer only declares what differs, and can switch off an inherited mention by key.
- Issued documents store the rule set ids used and the mentions as printed.

## Why

- A new country or a yearly change is a data change, not an application change. Today rule sets are seeded from code (`seed/france.ts`), so they ship with a deploy. An admin write path that validates rule sets, so changes no longer need a release, is planned.
- History is preserved: an invoice from 2026 still shows 2026 rules in 2027.

## Trade-offs

- JSON is only as safe as its validation. Today `resolveRules()` parses every layer with the Zod schema on read; validation on write comes with the admin write path.
- Every value needs an official source, stored in `sources`, and someone has to check them each year.
