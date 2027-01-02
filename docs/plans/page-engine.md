# Plan: SEO page engine (four parts, in this order)

**Status:** 1A (Generate button) built 2026-12-30, see ADR 0012. The rest is not started.

End goal: useful new pages reach client websites steadily, with little input. All client sites are
on Base44 for now.

## 1. Page generation
- **Pages are data, not code.** One JSON file per page (`src/data/localPages/<region>--<city>--<service>.json`)
  drawn by one shared layout. FLO.OS can already create a file, build-check, preview, publish and
  undo it (ADR 0008), so a generated page is a `create` fix. Each client site needs the layout added once.
- **1A. Generate button.** Pick a service and city. The research model reads the live results and local
  facts, writes the page, and FLO.OS checks it before it reaches the approval list.
- **1B. Page finder.** Compares what ranks for rivals with what the client has and ranks ideas by
  search demand, how close the client already is, job value and proof available.
- **1C. Schedule.** Per client: how many drafts a week. The top idea is drafted overnight.
- **Checks every page must pass:** a set share of its sentences differs from every other page on the
  site; every local fact has a source; claims, reviews and prices come only from an approved client
  fact sheet; no existing page already targets the same search; required parts present; site builds.
- **Drafts are hidden** (404 and noindex) even if the site is published for another reason.
- **Approval:** a person approves each page. Auto-publish is a later, per-client switch that needs its
  own decision record, a track record of approved pages, a weekly cap and a one-click stop.

## 2. Backlink suggestions
- Find sites linking to rivals but not the client, and pages worth linking to. Suggest the target
  page, link text, type and budget. A person orders; nothing is bought by FLO.OS.
- Google counts paid links that pass ranking credit as link spam unless marked `sponsored` or
  `nofollow`. Every paid suggestion shows that warning. Free and earned links are listed first
  (suppliers, manufacturers, associations, local press).

## 3. Ranking reports and trends
- Google position and map position per search and city, weekly. Page results 14, 28 and 60 days after
  publishing. Feeds the page finder and decision cards.

## 4. Google change check
- Read Google's public status feed (`https://status.search.google.com/incidents.json`) daily, since
  updates can run in under a day. Mark updates on ranking charts and write a plain monthly summary.

## Needed
- One OpenRouter key in Vercel (part 1), entered by the owner, with a monthly spend cap. Models are settings, not code.
  Writing: Kimi K3 family (owner decision, 2026-12-30). Research and fact check: Gemini 4 Hydrogen.
- The writer only sees the saved fact sheet, never the open web. A separate check then compares every claim to it.
- Search data: start with Base44's SEO research endpoints (existing connection, weekly budget). Move to
  DataForSEO if the budget or location detail falls short.
