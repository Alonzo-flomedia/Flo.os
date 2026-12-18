# Setup runbook

## Prerequisites
- Node 20+ (22 recommended) and npm
- Python 3.9+ for DB tests
- Either Docker + Supabase CLI (full local stack) **or** any Postgres 14+ (DB tests only)

## 1. Database tests (fastest check)
Against any Postgres where your user can `CREATE DATABASE`:
```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r tests/db/requirements.txt
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres pytest -q tests/db
```
The tests create a throwaway database, load `tests/db/supabase_stub.sql` (stand-in for Supabase
auth), apply `db/migrations/*`, load synthetic fixtures, and drop the database afterwards.

## 2. Local Supabase + console
```bash
supabase init                      # once; creates supabase/
rm -rf supabase/migrations && ln -s ../db/migrations supabase/migrations
supabase start                     # prints API URL + anon key
supabase db reset                  # applies db/migrations
```
Create users in Supabase Studio (Authentication → Add user), then make yourself an admin with SQL:
```sql
insert into public.platform_admins (user_id)
select id from auth.users where email = 'you@flomediamarketing.com';
```
Optionally load demo tenants: run the `clients` / `memberships` / `connections` / `sync_runs`
inserts from `tests/fixtures/two_tenants.sql` (skip the `auth.users` insert — create those users in Studio).

```bash
cp .env.example apps/console/.env.local   # fill URL + anon key from `supabase start`
npm install
npm run dev                                # http://localhost:3000
```

## 3. Staging / production
- Separate Supabase projects for dev, staging and prod; separate Vercel environments.
- Apply migrations with `supabase db push` from CI only, never by hand against prod.
- Console env vars: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. The service-role
  key is never given to the console.

## Onboarding a client (foundation milestone)
1. Admin inserts the `clients` row (slug, timezone, trades, ZIPs, budget cap).
2. Admin adds `memberships` for the operator and client owner.
3. Connections are recorded with `status = 'pending'` until access is approved; secrets go to Vault.

## Google connections (SEO module)
1. In Google Cloud Console (signed in as the Flo Media account), create a project `flo-os`.
2. Enable APIs: **Google Search Console API**, **Google Analytics Data API**, **Google Analytics Admin API**.
3. OAuth consent screen: External; app name "FLO.OS by Flo Media"; support email
   alonzo@flomediamarketing.com; scopes `openid`, `email`, `webmasters.readonly`, `analytics.readonly`.
   While in Testing, add each client's Google login as a test user.
4. Credentials → Create OAuth client ID → Web application. Authorized redirect URIs:
   - `https://flo-os-mu.vercel.app/api/connect/google/callback`
   - `http://localhost:3000/api/connect/google/callback`
5. Set server env vars (Vercel → Project → Settings → Environment Variables, and `apps/console/.env.local`):
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (mark as Sensitive in Vercel)
   - `TOKEN_ENCRYPTION_KEY`: 32 random bytes, base64 (`openssl rand -base64 32`). Rotating it
     invalidates stored tokens; everyone reconnects.
6. Apply `db/migrations/20261218000100_oauth_connections.sql` in the Supabase SQL Editor, then redeploy.
