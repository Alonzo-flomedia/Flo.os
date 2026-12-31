# Build status

_Last updated: 2026-12-30_

## Live
| Area | What works |
|---|---|
| Lead ledger | JobTread sync, manual leads, Weekly to Yearly reports, spend lines, goals |
| Calls | CallRail sync and calls by source (not matched to jobs) |
| Paid media | Google Ads and Meta campaign totals, read-only |
| SEO | Search Console and Analytics snapshots, read-only |
| Website | Weekly crawl; approve, preview, publish and undo fixes on Base44 sites |
| Decisions | One card per problem or idea: proof, your call, what was done, result (Flo Media admins) |
| Access | Email sign-in, invites, roles, financials permission, tenant isolation tested in CI |

## Built, waiting on something
| Item | Waiting on |
|---|---|
| Decision cards (ADR 0011) | Database change `20261230000100_decision_cards`, then release |
| Google Business Profile | Google's API approval |

## Not built
- Fair result checks on decision cards (before/after with last year, time to close, small-number rule).
- Any AI inside the product: diagnosis, recommendations, drafting.
- Funnel, Reputation, Reports and Approvals modules (shown as not released).
- `services/worker`, `services/executor` and `playbooks` (README only).
- Changes to ad accounts. FLO.OS only reads them.
