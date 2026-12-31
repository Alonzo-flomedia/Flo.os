# ADR 0011: Decision cards

**Date:** 2026-12-30 · **Status:** accepted

## Problem
FLO.OS noticed things but nothing followed them up. Alerts, reasons, website fixes and results sat in
separate places, so nobody could say later what was decided, why, or whether it worked.

## Decisions
1. **One card per problem or idea**, kept in `flo_memory` rather than a new table. Existing entries stay.
   The page works out four lists: needs your call, ready to check, in progress, finished. Entries that
   need no decision go in the log.
2. **Alerts open the card.** The nightly job and the buttons on Overview use the same function
   (`app.upsert_alert_card`), so they always reach the same card.
   - Act or Watch: later alerts in the same direction update that card, until two weeks past its check date.
   - Ignore: quiet for that calendar week. If it is still happening next week, a new card asks again.
   - Back to normal before anyone decides: it stops asking. Stale data changes nothing.
3. **The proof is frozen when the call is made.** Later readings go in `latest`.
4. **Website fixes log themselves** through a trigger on `site_edits`. Fixes that go live on the same
   day share a card, because their effects can't be told apart. A logging failure never blocks a publish.
5. **Quiet SEO shows on Overview** after 14 days with no live fix and no organic search card saying what was
   done. Planning doesn't count. Clients with no search or website connection don't see it.
6. **Admins only**, by the existing row policy. Operators still see alerts, without the buttons.

## Limits
- A likely cause is a person's guess, and a result is a person's judgement. Nothing here proves cause.
- Work done outside FLO.OS only counts once someone adds it to a card.
- Website cards are checked by hand after 28 days. Fair before/after checks come later.
