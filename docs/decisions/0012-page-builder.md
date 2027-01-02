# ADR 0012: Page builder

**Date:** 2026-12-30 · **Status:** accepted

## Problem
A good city page needs local research, original writing and a fact check. By hand that is hours a page.
Pages mass-made by AI without those break Google's rules and can contain false claims.

## Decisions
1. **One button, separate jobs.** Research, writing and checking are separate steps with separate models.
   The writer never has web access: it sees only the saved fact sheet, the client's approved facts, and
   the site's published projects.
2. **A fact counts only if FLO.OS finds it.** Each fact comes with a web address and quoted words. FLO.OS
   opens the page itself and looks for them. Facts it can't find are shown but never given to the writer.
   Fewer than 5 confirmed facts stops the page.
3. **Code fills in what must be real.** The writer names photos, links, sources and reviews by id from
   lists; the real values are filled in by code. Anything not on a list is refused.
4. **Checks before a person sees it:** format, every figure traced to the material, wording shared with other
   pages on the site, and a claim-by-claim check by the research model. Up to two automatic
   corrections; whatever is still open is shown, and sending the page then needs a ticked box.
5. **A person approves.** The AI steps can't touch the website. A signed-in staff member sends the page,
   which becomes an ordinary "new file" website fix (ADR 0008): restore point, build check, preview,
   publish, undo. The database builds that file from the saved page, so what was checked is what is sent.
6. **Pages are data; each site owns its design.** A site needs a layout for the page file, its own
   checker in the build, and `scripts/page-engine-info.mjs`, which prints its cities, services, written
   pages and projects (`version: 1`). Without it the builder says the site isn't ready.
7. **Spending stops at a monthly cap per client**, checked before each step. Every call's cost is saved,
   including failed ones. A page under way can pass the cap by at most one step.
8. **Each step is its own server run**, started through `/api/cron/page-step` with the scheduler
   secret, because one run is limited to 300 seconds. A lease and attempt number stop a step
   from being saved twice. A step that is cut off can be continued from the page.
9. **Models are settings.** One OpenRouter account; the key stays in Vercel. Requests ask for providers
   that don't keep or train on the data.

## Limits
- Pages that need JavaScript, or are PDFs, can't be confirmed as a source, so their facts are dropped.
- The claim check is a model's judgment. It lowers the risk of a wrong claim; it doesn't remove it.
- Nothing is made on a schedule yet, and nothing is published without a person.
