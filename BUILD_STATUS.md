# Build status

_Last updated: 2026-12-21_

## Reporting views (ADR 0009), 2026-12-21
| Item | Status |
|---|---|
| Lead ledger tabs: Leads · Weekly · Monthly · Quarterly · Bi-Yearly · Yearly | Built; typecheck + build pass. Not yet seen in a browser against live data (needs the migration). |
| Migration `20261223000100_reporting_views.sql` (settings, CRM facts, salespeople, spend, notes, financials permission, preferences, job-group decisions, ad history) | Written; applies cleanly with all earlier migrations in a local Postgres (PGlite). **Not run on production.** |
| DB tests `tests/db/test_reporting_views.py` | Written; the same scenarios pass locally in PGlite. Runs on GitHub CI (pytest). |
| Math: `lib/reporting.ts` + 12 unit tests (synthetic) | Done; `npm test` passes and runs in CI. |
| JobTread sync: rep, job number, appointment-set time, first estimate, first signing, unit-job signings, "not a group" decisions | Done (typecheck). Takes effect at the first sync after the migration. |
| Ad spend history backfill to Jan 1 for linked spend lines | Done (collector). Runs once per ad account after the migration. |
| Reporting setup screen (counting rules, counted sources, spend lines + ad-account link, salespeople, job groups); financials switch on the team list; Paid media hidden without financials | Built. |
| One-time import (`npm run import:legacy -- <folder>`) and parity check (`npm run parity -- <folder>`) | Import SQL generated and checked twice in PGlite (second run changes nothing). Parity: spend matches every month in both modes; counts need a run with the CRM key. |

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
