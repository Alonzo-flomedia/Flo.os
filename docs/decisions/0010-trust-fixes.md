# ADR 0010: Trust fixes

**Date:** 2026-12-28 · **Status:** accepted

## Problem
The nightly lead alarm ran before the CRM sync, so its last 7 days were missing most of a day, and it
couldn't tell a broken sync from a drop in leads. Lead numbers were defined in several places that
applied different client rules. A failed sync was only visible to someone who opened the app. A push
to `main` deployed whether or not the tests passed.

## Decisions
1. **One counting rule.** `countedLeads()` / `isAppointment()` in `apps/console/src/lib/reporting.ts`
   define it for every screen (Leads tab, goals and all reports). This replaces the separate
   `summarize` that ADR 0005 pointed to. The nightly job runs in the database, so
   `app.counted_leads()` repeats the rule in SQL. Both must pass the same cases,
   `tests/fixtures/lead_counting.json`. **Change a rule → change both, and add a case.**
2. **Trends need fresh data.** The nightly checks run at 13:00 UTC, after every sync. They compare the
   last 7 *full* days with the 4 weeks before. If the CRM's last sync failed or is over 36 hours old
   there is no lead trend and results aren't measured: the data is reported as stale instead.
3. **Problems are shown and sent.** Overview shows staff failed or quiet connections and big swings,
   worked out live. `/api/cron/nightly-checks` sends one email, only on days something is wrong.
4. **All rows or an error.** Anything that adds up rows uses `allRows()`: Supabase drops rows past
   1,000 without saying so. Failed reads stop the page instead of counting as zero.
5. **Tests before deploy.** GitHub only accepts a commit on `main` once its checks pass (setup runbook).
6. **Database changes record themselves** in `app.applied_migrations`, and the nightly check warns when
   the console expects one that hasn't been run.

## Limits
- A trend is a prompt to look, not a cause. It knows nothing about seasons or holidays.
- If the nightly check itself doesn't run, no email goes out. Overview still shows stale data.
- Weekly website crawls aren't part of the 36-hour check.
