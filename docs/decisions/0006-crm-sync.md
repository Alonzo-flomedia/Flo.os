# ADR 0006: CRM sync (JobTread first)

**Date:** 2026-12-20 · **Status:** accepted (Alonzo: "match the existing dashboard")

**Context.** The pilot client's existing dashboard already counts leads, appointments and wins from
JobTread, and those numbers are trusted. FLO.OS copies its rules instead of inventing new ones.

**Decisions.**
- **Read-only.** FLO.OS only reads from the CRM. Nothing in the CRM is created or changed.
- **Connect with a key.** Staff paste a JobTread grant key on the Integrations page. The console checks
  it with JobTread, encrypts it (AES-256-GCM, `TOKEN_ENCRYPTION_KEY`, same as ADR 0002) and stores only
  the ciphertext. `connect_api_key()` is staff-only. Use a key made for FLO.OS, so it can be revoked
  on its own.
- **One CRM job = one lead.**
  - Received: when the job was created (cohort rule, ADR 0005).
  - Source: the client's source field. A name the client doesn't have yet is added as a new source
    (channel "other") so nothing is dropped; jobs with no source go to "Not set in CRM".
  - Appointment: the client's appointment field → `leads.appointment_at`. A lead with an appointment
    counts as an appointment even if it was later lost.
  - Won: at least one approved customer order (proposal, contract or change order).
    Value = all approved customer orders; won date = the first approval. A stage name alone never
    makes a win.
  - Otherwise the stage comes from the client's stage field through `crm_settings.stage_map`
    (e.g. "Closed Lost" → lost); unmapped: Appointment booked if there is an appointment, else New.
  - Customer detail: name and ZIP only. No phone, email or street address is stored.
- **Field names per client** live in `crm_settings` (database), not in code.
- **Split deals (ADR 0005, rule 2).** `crm_job_groups` lists a parent job and its child jobs. A child
  never counts on its own; its approvals and dollars roll into the parent. The sync flags won jobs
  that share a street address as possible splits for a person to confirm.
- **Sync.** Every night (`/api/cron/crm-daily`, 11:00 UTC) and on "Sync now" (staff, at most every
  5 minutes). Each run reads every job and replaces the client's CRM leads: changed jobs are updated,
  deleted jobs and new group children are removed. Writes need the scheduler secret
  (`store_crm_jobs()`), so no user can write CRM numbers directly.
- **Never overwrite what only a person knows.** Notes, service, phone and email on a lead are never
  touched. Stage and value of a synced lead can't be edited in FLO.OS (edit them in the CRM).
- **Safety stop.** A sync that would remove more than a quarter of a client's synced leads (20+) is
  refused and recorded as a failed run for a person to check.

**Not yet.** A screen for stage mapping (SQL for now) and other CRMs. Done since: sales rep
reporting, the weekly activity view ("signed this week") and the job-group screen (ADR 0009), and
CallRail (ADR 0007).
