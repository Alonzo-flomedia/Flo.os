# ADR 0001 — Foundation tenancy model

**Date:** 2026-12-17 · **Status:** accepted (proposed by build, pending Alonzo review)

- **Tenant = `clients` row.** Every tenant-owned table carries `client_id`; child tables use composite
  FKs `(id, client_id)` so a row can never point at another tenant's parent.
- **Roles.** Flo Media admins are global (`platform_admins`). Per-client access is a `memberships` row
  with role `operator` or `client_owner`. No self-service integration in v1.
- **Enforcement in Postgres.** RLS policies call `SECURITY DEFINER` helpers
  (`app.can_view_client`, `app.can_operate_client`, `app.is_flo_admin`) with a pinned `search_path`.
  The console uses only the anon key + user JWT. The worker uses `service_role`.
- **Client owners** see clients and (later) results, not connections or sync runs.
- **Secrets.** `connections.secret_ref` stores a reference (e.g. Supabase Vault id), never the secret,
  and is not granted to `authenticated` at all — column-level privilege, not just RLS.
- **Idempotency.** `sync_runs (connection_id, idempotency_key)` is unique so replays are no-ops.
- **Migrations dir.** `db/migrations` per spec; Supabase CLI reads it via `supabase/migrations` symlink.
