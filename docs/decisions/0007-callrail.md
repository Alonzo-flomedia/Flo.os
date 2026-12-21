# 0007 · CallRail call tracking

**Status:** accepted · 2026-12-21

## Decision

CallRail is connected per client with an API key and synced every night (plus "Sync now").

- **Connecting.** Staff paste a CallRail API key on the Integrations page. FLO.OS checks it,
  lists the active companies it can see (an agency key can see many), and connects the client to
  exactly one: `external_account_id = '<account id>/<company id>'`. The key is encrypted like the
  CRM key (ADR 0006) and only the ciphertext is stored. Reconnecting to a different company
  clears the calls from the old one.
- **Calls are not leads.** The CRM is the client's list of leads (ADR 0006), and most callers
  also become a CRM job. Turning calls into leads would count those people twice, so calls live
  in their own table (`public.calls`) and are reported next to the ledger, not inside it.
- **What is kept.** Only call facts: when, inbound/outbound, answered, voicemail, first-time
  caller, talk time, CallRail's source / tracking number name / medium / campaign / keywords,
  the landing page without its query string, and CallRail's lead status and value. No caller
  name, phone number, location, recording or transcript is copied into FLO.OS.
- **Sync window.** The first sync reads the last 12 months; later syncs re-read the last 30
  days, because CallRail fills in lead status, value and attribution after the call. Calls
  missing from CallRail's answer for those days were deleted there and are removed here.
  Days are the client's own calendar days (`business_timezone`), and CallRail is asked for
  the same time zone.
- **Safety stop.** A sync that would remove more than a quarter of the calls already stored for
  the window (when there are 20+) is refused for a person to check, like the CRM sync.
- **Writes.** Only `store_callrail_calls()` writes calls, and only with the scheduler secret.
  Members can read their own client's calls (`call_summary()` runs as the caller, under RLS).

## Shown

- Integrations → "Call tracking" card: connect, status, last sync, Sync now, Disconnect.
- Lead ledger → "Calls by source · last 90 days" (inbound calls, first-time callers, answered
  share, average talk time, calls marked good lead in CallRail). Hidden for clients without
  CallRail, so no empty numbers are shown.

## Not yet

Matching a call to the CRM job it became (needs the caller's number on both sides), call
volume in goals, and form submissions from CallRail.
