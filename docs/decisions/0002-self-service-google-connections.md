# ADR 0002 — Self-service Google connections for SEO

**Date:** 2026-12-18 · **Status:** accepted (Alonzo)

**Context.** Spec v2 says "no self-service client integration in v1" and places SEO/AEO in Phase 4.
Alonzo chose to bring the SEO module forward and let clients connect their own Google Search
Console and Google Analytics from the console.

**Decision.**
- Any member of a client (Flo admin, operator, client owner) may connect **Search Console** and
  **GA4** for that client. Other providers (Ads, CRM) stay Flo-managed.
- Scopes are **read-only** (`webmasters.readonly`, `analytics.readonly`) plus `openid email`.
  Each provider gets its own consent; PKCE + state cookie on the OAuth flow.
- Refresh tokens are encrypted in the console with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`, server
  env only) and stored as ciphertext in `connection_credentials`, which no client role can read.
  Members reach their own tenant's ciphertext only via checked `SECURITY DEFINER` functions.
- Client owners can now see their own tenant's `connections` rows (status only). Sync runs stay staff-only.
- Data is read **live** from Google on page view (no caching between users). Moving reads into the
  ingestion worker with stored daily snapshots is the Phase 1 follow-up.
- Disconnect deletes the stored token and revokes it at Google.

**Consequences.** Google Cloud project with an OAuth consent screen is required. Until Google
verifies the app, it runs in "Testing" mode: only listed test users (≤100) can connect, and
refresh tokens expire after 7 days. Submit for verification before onboarding clients broadly.
