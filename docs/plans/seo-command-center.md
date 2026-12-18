# Plan — SEO / AEO command center (parked until Blyss is connected)

Goal: an SEO department that finds problems, spots opportunities, prioritises work and
recommends fixes — not a SEMrush clone. Data provider: DataForSEO (Ahrefs only if its backlink
data proves insufficient). Search Console via the existing OAuth connection.

**Already in place:** Search Console/GA4 OAuth, daily snapshots in Supabase, per-tenant RLS,
sync_runs logging, the scheduler pattern (ADR 0003).

**Phases**
1. **Rank tracking + keyword research** — per-client keyword lists, scheduled SERP checks
   (DataForSEO), ranking history and movement. Per-client monthly data budget and a cost ledger
   (`seo_api_costs`) checked before every paid call.
2. **Site audit + local SEO** — DataForSEO On-Page (broken links, metadata, indexing) and
   Google Maps rankings by ZIP grid using the client's service ZIPs.
3. **AI recommendations** — Claude reads stored data (never live) and produces a ranked task
   list per client. Suggestions only; no automated changes until approval/safety controls exist.
4. **Later** — competitor gaps, content opportunities, backlinks, AI-search (AEO/GEO) visibility.

**Rules:** sections ship only when they show real data; unreleased ones stay hidden. Costs are
tracked per client per call. Revenue attribution waits for the lead ledger to have real volume.

**Decisions needed:** DataForSEO account (Flo Media pays; key server-side only), monthly data
budget per client, pilot client (suggest Flo Media itself, then Blyss once authorised).
