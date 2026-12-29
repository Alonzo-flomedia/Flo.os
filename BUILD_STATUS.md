# Build status

_Last updated: 2026-12-28_

## Live
| Area | What works |
|---|---|
| Lead ledger | JobTread sync, manual leads, Weekly to Yearly reports, spend lines, goals |
| Calls | CallRail sync and calls by source (not matched to jobs) |
| Paid media | Google Ads and Meta campaign totals, read-only |
| SEO | Search Console and Analytics snapshots, read-only |
| Website | Weekly crawl; approve, preview, publish and undo fixes on Base44 sites |
| Memory | Decisions, results and nightly observations (Flo Media admins) |
| Access | Email sign-in, invites, roles, financials permission, tenant isolation tested in CI |

## Built, waiting on something
| Item | Waiting on |
|---|---|
| Trust fixes (ADR 0010) | Database change `20261228000100_trust_fixes`, then release |
| Morning problem email | App password in Vercel (setup runbook) |
| Tests required before main | GitHub branch rule (setup runbook) |
| Google Business Profile | Google's API approval |

## Not built
- Any AI inside the product: diagnosis, recommendations, drafting.
- Funnel, Reputation, Reports and Approvals modules (shown as not released).
- `services/worker`, `services/executor` and `playbooks` (README only).
- Changes to ad accounts. FLO.OS only reads them.
