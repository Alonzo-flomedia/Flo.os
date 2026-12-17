# FLO.OS

Flo Media's multi-tenant AI marketing operating system for construction companies.
Spec: *FLO.OS Build Specification v2* (Dec 17, 2026). Current milestone: **foundation** — see
[BUILD_STATUS.md](BUILD_STATUS.md).

```
apps/console        Next.js + Supabase Auth operator console
services/worker     Python ingestion worker (not started)
services/executor   Privileged action executor (not started)
packages/contracts  Shared TypeScript types mirroring the schema
db/migrations       Postgres migrations (Supabase), tenant-scoped RLS
tests/db            Migration, RLS and integrity tests (pytest)
tests/fixtures      Synthetic two-tenant data — never real client data
playbooks           Versioned analyst playbooks (Phase 2+)
docs/runbooks       Setup and operations runbooks
docs/decisions      Architecture decision records
```

Start here: [docs/runbooks/setup.md](docs/runbooks/setup.md).

## Ground rules
- Clients own their data and accounts; existing CRMs, CMSs and ad accounts stay the systems of record.
- The console never holds a service-role key. Tenant isolation is enforced in Postgres (RLS).
- No production secrets or raw client exports in Git. No external account writes until the
  executor's controls (kill switch, dry-run, caps, audit, rollback) exist and pass drills.
- Unreleased modules are shown as unavailable — never with fake metrics.
