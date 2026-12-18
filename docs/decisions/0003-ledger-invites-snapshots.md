# ADR 0003 — Lead ledger, invitations, client settings, daily Google snapshots

**Date:** 2026-12-18 · **Status:** accepted (Alonzo)

**Context.** The DataForSEO "SEO command center" is parked until Blyss is connected
(see `docs/plans/seo-command-center.md`). Alonzo asked for the groundwork first.

**Decisions.**
- **Client settings** are edited by operators and Flo admins via `update_client_settings()`
  (validates time zone and ZIPs). Client owners see them read-only.
- **Invitations.** Staff invite an email to a client (operators may invite client owners;
  only Flo admins invite operators). The invitee signs in with an emailed link (Supabase OTP);
  `claim_invitations()` turns open invitations into memberships, and only for a **confirmed**
  email. No service-role key is needed in the console. Accounts can be created by anyone via
  the link, but they see nothing without an invitation.
- **Lead ledger.** `leads` + `lead_status_changes` (audit trail written by trigger). All members,
  including client owners, may log leads and update status/value (owners know which jobs
  signed); only staff delete. `won_at` is maintained by trigger; leads cannot change tenant.
  `(client_id, external_source, external_id)` is unique for future CallRail/CRM syncs.
- **Daily Google snapshots.** A Vercel Cron job (`/api/cron/google-daily`, 10:00 UTC) pulls
  Search Console and GA4 daily rows (90-day backfill, then the last 9 days) and a 28-day top list
  into `search_console_daily`, `ga4_daily`, `google_top_lists`, logging a `sync_runs` row. The SEO
  page reads only stored data. Writes require the **scheduler secret** (`CRON_SECRET`, server env
  only; its SHA-256 lives in `app.scheduler_secret`), so no user can write numbers into history
  directly; "Refresh now" checks the user's access in Postgres first, then stores server-side.
- **Fix.** `app.can_operate_client` returned NULL for non-members; now a strict boolean.

**Not yet.** Cost per lead (needs ad spend ingestion), automatic lead capture (CallRail/CRM),
GA4 unique users over a range (daily averages shown instead of a misleading sum).
