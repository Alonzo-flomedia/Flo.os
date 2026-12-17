# Build status

_Last updated: 2026-12-17_

## Current milestone: Foundation (Phase 0 → 1)
| Item | Status |
|---|---|
| Repo, CI (DB tests, console typecheck/build, secret scan) | Done — 34 DB tests pass locally on Postgres 16; CI not yet run on GitHub (no remote) |
| Migrations: clients, memberships, platform_admins, connections, sync_runs | Done |
| RLS + role tests (admin / operator / client owner / outsider / anon) | Done |
| Console auth (Supabase email+password), client switcher, overview, integrations (read-only) | Typecheck + build pass; not yet run against a Supabase project |
| Synthetic fixtures for two tenants | Done |
| Setup runbook | Done |

Out of scope for this milestone: external account writes, live client data, ingestion adapters,
autonomous agents, the executor.

## Next (W4–W6 per spec)
Lead ledger schema (`raw_events`, `ad_daily`, `leads`, `lead_events`, `jobs`, `attribution_links`),
connector vendor selection (Windsor.ai / Supermetrics / Fivetran trial), first read-only sync
for Google Ads / GA4 / Search Console.

## Open decisions blocking later work
See spec §07: pilot access (Blyss authorization + CRM export), connector vendor, attribution rules,
worker host, website adapters, commercial terms.
