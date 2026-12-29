# ADR 0005: Client playbook and metric definitions

**Date:** 2026-12-18 · **Status:** accepted

## Principle

Every client works differently: their own sources, words, rules and goals. Underneath, FLO.OS
keeps one shared structure, so every client is measured the same way and can be compared.
These lessons come from a year of running a real contractor dashboard: the hard part is never
the charts, it is making every number mean one exact thing.

| Varies per client (playbook)                        | Fixed for everyone (structure)               |
|-----------------------------------------------------|----------------------------------------------|
| Lead source names (e.g. "Angi", "Supplier program") | Channel each source maps to (15 channels)    |
| Stage names ("Estimate set", "Contract signed")     | The 7 underlying stages, in order            |
| Which stages are used (New and Won always are)      | What "appointment" and "won" mean            |
| Close-rate basis, spam rule, week start, win rule   | How each metric is calculated (below)        |
| Goals and tactics in their own words; numeric goals | Time zone = the client's business time zone  |

## Metric definitions

All of them are calculated in `apps/console/src/lib/reporting.ts` (moved there by ADR 0010; ADR 0009
adds the per-client counting settings).
No page computes lead numbers any other way.

- **Lead:** a row in the lead ledger. Spam is excluded unless the playbook says spam counts.
- **Period:** a lead belongs to the period it **came in** (`received_at`), in the client's time
  zone. This is a cohort view ("what became of this month's leads"). Activity views ("what was
  signed this week") will be added separately and labelled as such. The two never need to match.
- **Appointment:** a counted lead that reached Appointment booked, Quoted or Won, or that has an
  appointment recorded in the CRM (`appointment_at`), even if it was later lost.
- **Won:** a counted lead whose stage is Won. When the playbook's win rule is `signed_contract`,
  the CRM sync (ADR 0006) sets Won from an approved contract. Stage alone won't count then.
- **Won revenue:** the total `job_value` of won leads.
- **Close rate:** won ÷ leads, or won ÷ appointments, per the playbook. It is shown as "—" when the
  divisor is 0. With the appointments basis it can go over 100% if wins skip the appointment stage.
  That is shown as is, not capped, because it points at a data-entry problem worth seeing.
- **Set rate:** appointments ÷ leads.
- **Goals:** compare the period-to-date value with the target. The pace marker is the share of the
  period already gone. Goals can cover all sources, one channel or one source.

## Rules carried over

1. A win should come from a fact (a signed contract) once a CRM is connected, not from someone
   remembering to update a stage.
2. One deal split into several CRM jobs counts once, with all of its dollars, in the parent's
   period. Required before any CRM sync ships.
3. Show anything that doesn't match: unknown sources, unassigned reps, failed syncs. Never drop it
   silently.
4. Syncs are safe to re-run and never overwrite what only a person knows, such as spend or notes.
5. Bad CRM records are fixed in the CRM, not hidden by dashboard logic.
6. Suggest, don't decide. The system flags, and a person confirms.

## Access

Staff (operators and admins) edit the playbook, sources and goals. Client owners can read all of it.
A lead must use a source that belongs to the same client (a composite foreign key). A source that
has leads can't be deleted, only switched off. Every new client gets 9 starter sources and a
default playbook automatically.
