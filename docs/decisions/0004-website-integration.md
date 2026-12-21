# ADR 0004 — Website integration (three levels)

**Date:** 2026-12-18 · **Status:** levels 1–2 accepted; level 3 for Base44 sites in ADR 0008

- **Level 1 — URL only (required at onboarding).** `clients.website_url`; New client form asks
  only name + website and starts a crawl. Platform-agnostic crawler (`lib/crawler.ts`): robots.txt
  (grouped user-agents, longest-match allow/disallow), sitemaps (nested), internal links, ≤150
  pages / 2 min per crawl, 4 parallel fetches. SSRF guard on every redirect hop (public IPs only,
  ports 80/443, no credentials). Per-page facts + 17 issue checks; site-wide duplicate titles /
  descriptions and links to broken pages. Stored via `store_website_crawl()` (scheduler secret
  only) into `website_pages` (inventory), `website_crawls`, `website_changes` (added / removed /
  content / status / SEO changes). Only complete crawls can mark pages removed. Re-crawled when
  older than 7 days by the daily `/api/cron/website-weekly` job; "Crawl now" for members
  (max once per 10 min, runs after the response).
- **Level 2 — Search Console + GA4.** Existing OAuth connections (ADR 0002/0003), now shown with
  level 1 and 3 on the Integrations page.
- **Level 3 — CMS editing.** Base44 sites: ADR 0008 (approval per fix). Other builders: not built. The spec forbids external writes until approval and
  safety controls exist. Shown as "Not available yet"; every change will require approval.
- **AI access.** Website facts are structured tables (pages, issues, changes) scoped by RLS, ready
  for the decision engine to read.
- **Known limit.** DNS is checked before each fetch; a DNS-rebinding race remains possible in
  theory. Pin resolved IPs per connection (undici Agent with custom lookup) before crawling
  untrusted sites at scale.
