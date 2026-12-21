# ADR 0009: Reporting views and legacy counting rules

**Date:** 2026-12-21 · **Status:** accepted (Alonzo, 2026-12-21: recommended answers A–D, plus real ad-account spend)

## Context

The pilot client's old dashboard (a Base44 app) has five reporting views that its owners use every week:
Weekly, Monthly, Quarterly, Bi-Yearly and Yearly. ADR 0006 copied its CRM rules for the lead ledger.
This ADR finishes the job. The views move into FLO.OS under **Lead ledger**, built for any JobTread
client. Wherever the old dashboard counts differently from FLO.OS, the old rule becomes a **playbook
setting** (ADR 0005). The pilot client gets the old dashboard's behavior. New clients get FLO.OS's
defaults. No code checks which client it is running for.

The old dashboard's source code is the spec. Where a written description and the code disagree, the
code wins, and the disagreement is listed here.

## Counting rules: what differs, and the setting for each

| # | Rule | Old dashboard (pilot setting) | FLO.OS default | Setting |
|---|---|---|---|---|
| 1 | Appointment | the CRM appointment field has any value, nothing else | stage reached Booked/Quoted/Won **or** the field has a value. In FLO.OS a CRM win always has stage Won, so today every win counts as an appointment. | `appointment_rule`: `stage_or_field` / `field_only` |
| 2 | Close rate | won ÷ appointments, not capped | won ÷ leads | `close_rate_basis` (exists) |
| 3 | Spam / junk | counted | left out | `spam_counts` (exists) |
| 4 | Job with a blank source, or a source not on the client's list | **not counted** (a warning names the unknown sources) | counted under "Not set in CRM", or under an auto-added source | `unlisted_sources`: `count` / `skip`. With `skip`, the job is still stored and listed in the ledger, but left out of the views. Auto-added sources start as "not counted" until a person accepts them. |
| 5 | Month boundary | midnight **UTC** | midnight in the client's time zone | `month_boundary`: `business_tz` / `utc`. It affects only Monthly through Yearly. Weekly always uses the client's time zone. |
| 6 | Cancelled appointments | still counted | still counted (no difference) | none |
| 7 | Reporting start | the views start at the first month someone added. Older CRM jobs never appear, not even in the year-over-year table. | everything in the CRM | `reporting_starts_on` (date, optional) |
| 8 | Won-jobs list and rep table | the code credits reps for jobs whose source isn't counted. The cards don't count those jobs. (No such job exists in the snapshot, so the numbers agree today.) | — | none. FLO.OS uses the same jobs for cards, reps and list, so they always add up. |

These rules are the same in both: cohort by job-created date. A win is at least one approved customer
order. Value = all approved orders, with change orders. Job-group children roll into the parent, in the
parent's period, source and rep. Source names match on trimmed, lowercase text.

## Weekly rules (copied from the old weekly sync)

Weeks run Sunday to Saturday (`week_starts_on`, which exists), in the client's time zone. The view covers
completed weeks only, with a Last 12 / Last 24 switch.

- **Leads:** jobs created that week. Settings 3 and 4 apply. Group children are skipped.
- **Estimates scheduled:** jobs whose appointment field was **filled in** that week. This is when the
  CRM recorded the value, not the appointment date and not the job-created date.
- **Estimates sent:** a job's first customer order named like an estimate (`estimate_doc_names`, the
  pilot uses two names), not a draft, placed by its issue date. A job counts once, in the week of its
  first one.
- **Jobs signed:** a job's first approved order named like an estimate, placed by its approval time.
  Change orders never count. Group children don't add to the count.
- **Signed value:** the value of that first signed document only. A group child's first signed
  document **does** add its value, in its own signing week. The old code does this, though the written
  description doesn't say so.
- **Highlighted source row:** the old view had a "Website Form Submissions" row matched by a fixed
  source name. It becomes `weekly_highlight_source` (optional).
- The page says, in one line, that Weekly counts by activity dates and Monthly by job-created date, so
  the two don't match.

## Spend

- **Spend lines:** name, category (ad spend, management, subscription, commercial campaigns, print),
  amount, monthly or yearly (yearly = ÷12 each month, or all in the start month), start and end date,
  and optional source tags. A line tagged to several sources is split evenly between them.
- **A source's spend for a month:** the sum of its tagged lines. Lines **replace** the source's stored
  figure. A source with no tagged line that month uses its stored figure.
- **Stored figures** are imported once from the old dashboard. Edit Month overrides are kept apart from
  them (see open question B).
- **Total Spend** = the sum of the per-source spend. Untagged lines are left out: setting
  `spend_total_includes_untagged` (pilot: off; default: on, shown as a "not tied to a source" row).
- **Ad Spend Only** keeps only ad-spend lines. It changes Total Spend, CPL, CPA and the spend column.
  A tagged source whose lines were all non-ad falls back to its stored figure. The old dashboard does
  this, and the pilot's Ad Spend Only totals depend on it.
- **Real ad-account spend (Alonzo's decision).** A spend line can take its amount from connected ad
  accounts instead of a typed figure. It can link to one or more Google Ads or Meta connections, and
  optionally to one Google Ads campaign type (for example only Local Services campaigns). For each
  month, the line's amount is the actual cost in those accounts that month (month-to-date for the
  current month), and it is still split evenly between the line's source tags. For a month with no
  synced history, the typed amount is used and marked "estimate". Lines with no ad account (management
  fees, subscriptions, platforms FLO.OS doesn't connect to) stay typed. Category still decides
  Blended vs Ad Spend Only. Ad spend history is backfilled to the client's reporting start (Google Ads
  and Meta both keep more than a year).

## Source ranking

The score is a weighted sum of set rate, average job, CPL and CPA, each min-max normalized across the
sources that have leads or spend. A source with no leads or no appointments scores 0 on CPL or CPA.
Weights are a setting, `ranking_weights` (pilot and default: 30/30/20/20).

**Intended difference 1:** the old ranking used each source's stored spend, not the spend shown
in the table. FLO.OS ranks with the same spend as the source table. This changes which sources count as
"active" (a source with spend but no leads now appears), and it follows the CPL toggle. The trend chart
and year-over-year table use the same spend too (they also used stored spend before).

**Intended difference 2:** lines linked to ad accounts show real spend, so spend, CPL, CPA and ranking
stop matching the old dashboard for those lines (the old fixed amounts ran about 40% under invoices).
Lead, appointment, win and dollar counts still match exactly. The parity check compares spend with every
line in typed mode, so the old math is still proven.

## Salespeople

`crm_settings.sales_rep_field` (pilot: the CRM's rep field; empty = no rep reporting). Each lead stores
its rep name. A job with no rep goes to an **Unassigned** row, so the rep table adds up to the cards.
Appointments run = counted jobs created in the period with an appointment, grouped by rep. Close % =
won ÷ appointments run. A new rep name from the CRM is added automatically. Reps can be marked
inactive.

## Access

- **Financials permission.** `memberships.can_see_financials` (default off). Flo Media admins and
  operators always see financials. Spend lines, stored and override spend, and the ad-platform daily
  tables all have RLS policies that require `app.can_see_financials(client_id)`, so the numbers can't be read through the API either. The
  old dashboard leaked spend through its API. This one doesn't.
- **Hide spend** is a per-user display preference (`user_preferences.hide_spend`), saved until it's
  switched off. It hides every spend card, column, toggle and ranking cost, on screen and in print. It
  is not a permission.
- **CPL mode** (Blended / Ad Spend Only) is saved per user the same way.
- **Staff only:** spend lines, job groups, salespeople, month notes and overrides, and Sync now. Client
  owners read.

## Data model (new and changed)

- `client_playbook`: settings 1, 4, 5 and 7, `ranking_weights`, `spend_total_includes_untagged`,
  `weekly_highlight_source`.
- `crm_settings`: `sales_rep_field`, `estimate_doc_names`.
- `leads`: `crm_number`, `sales_rep`, `appointment_set_at`, `first_estimate_sent_on`,
  `first_signed_at`, `first_signed_value`, and `child_signings` (for the weekly signed value). All are
  written only by the CRM sync.
- `lead_sources.counted` (setting 4).
- `salespeople` (client, name, active, sort order).
- `spend_lines`, `spend_line_sources` (composite foreign keys to the client's sources),
  `spend_line_accounts` (line → ad connection, optional Google Ads campaign type).
- `source_month_spend` (client, month, source, amount, kind = `stored` or `override`).
- `month_notes` (client, month, text).
- `crm_job_groups`: `decision` (`group` / `do_not_group`), `note`, `job_numbers`. A do-not-group entry
  stops those jobs from being suggested as a possible split again.
- `memberships.can_see_financials`; `user_preferences` (user, `hide_spend`, `cpl_mode`).

All tables are tenant-scoped, with composite foreign keys and RLS. Sync writes go through
`store_crm_jobs()` with the scheduler secret. The sync never touches spend, notes or overrides.

## Math lives in one place

All view math goes in `lib/reporting.ts`, next to `summarize()`: `monthlyReport`, `spendBySource`,
`rankSources`, `salesReport`, `weeklyReport`, `trend` and `yearOverYear`. It is unit-tested with
synthetic data. Pages only display.

## Answers (Alonzo, 2026-12-21)

- **A.** The trend chart and year-over-year table use the table's spend.
- **B.** An Edit Month override replaces that source's spend lines for that month. Imported stored
  figures stay fallback-only.
- **C.** Without the financials switch, the Paid media page and its tables are hidden too, in RLS.
- **D.** Month notes and overrides: staff only.

## Import and parity

- **Import.** `scripts/import-legacy-dashboard.ts` reads an export folder (kept out of Git) and writes
  SQL that a person reviews and runs once in the SQL editor. Every write is an upsert keyed on names or
  on `spend_lines.import_key`, and nothing is deleted, so running it twice changes nothing. Client
  values (settings, names, amounts) come only from the export folder.
- **Parity.** `scripts/parity-blyss.ts` recomputes every month and week with the real sync mapping
  (`lib/jobtread.ts`) and `lib/reporting.ts`, and compares them with targets read from the old
  dashboard: counts exactly, dollars to the cent, spend in typed mode. It reads the CRM with a key the
  person running it enters in their own terminal. A target cell known to be wrong in the export itself
  can be listed with its reason in the export folder; it is still printed, marked "explained".
- **Ad history.** `connections.ads_history_from` records how far back an ad account's daily spend is
  complete. The collector backfills once, to January 1, and a month counts as real spend only when
  every linked account covers it from its first day.

## Not changed

Possible-split suggestions keep FLO.OS's 120-day window, rather than the old same-month check, which
missed splits across months. Suggestions never change a number until a person confirms them.
