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
- **Database changes** are run by hand: paste the new file from `db/migrations` into the Supabase SQL
  editor and run it once, **before** pushing the code that needs it. Each file ends by adding its own
  name to `app.applied_migrations`. To see what has been run:
  `select name, applied_at, note from app.applied_migrations order by name;`
- **Releasing.** `main` deploys to production, and GitHub only accepts commits that passed CI:
  1. Push the commit to a branch: `git push origin HEAD:release`
  2. Wait for the three CI checks on that commit to pass.
  3. Push the same commit to main: `git push origin HEAD:main`
- **The GitHub rule** (once; Settings → Rules → Rulesets → New branch ruleset): target the default branch,
  enforcement Active, no bypass. Turn on "Restrict deletions", "Block force pushes" and "Require status checks
  to pass" with `migrations + tenant isolation`, `console typecheck + tests + build` and `secret scan`.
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

## Nightly Google snapshots and email sign-in
1. Apply `db/migrations/20261218000200_settings_invites_leads_snapshots.sql` in the Supabase SQL Editor.
2. Scheduler secret: generate 32+ random bytes, set it as `CRON_SECRET` (Vercel, Production, Sensitive;
   and `apps/console/.env.local`), then store **only its SHA-256** in the database:
   `insert into app.scheduler_secret (id, secret_sha256) values (true, '<sha256 hex>') on conflict (id) do update set secret_sha256 = excluded.secret_sha256;`
3. Supabase → Authentication → URL Configuration: Site URL `https://flo-os-mu.vercel.app`; add
   redirect URLs `https://flo-os-mu.vercel.app/auth/callback` and `http://localhost:3000/auth/callback`.
4. **Required for invites:** set up custom SMTP (Authentication → Emails → SMTP Settings). Any SMTP
   provider works. Supabase's built-in sender only delivers to the Supabase organization's own team,
   about 2 emails an hour. Enter the SMTP password in Supabase only, never in Git or Vercel.
5. Email wording: new people get the **Confirm signup** template, existing users get **Magic Link**.
   Both also serve ordinary sign-ins, so use neutral text in each. Subject: `Sign in to FLO.OS`. Body:
   `<p>You have access to FLO.OS, the Flo Media marketing console.</p><p><a href="{{ .ConfirmationURL }}">Sign in to FLO.OS</a></p><p>If you didn't expect this, ignore this email.</p>`

## Morning problem email
Sent by `/api/cron/nightly-checks` at 13:00 UTC, only when a sync failed, data is over 36 hours old, a
database change hasn't been run, or the nightly checks broke.
1. In the Google Workspace account that will send it: Google Account → Security → App passwords → create one
   named "FLO.OS alerts".
2. In Vercel (Production, Sensitive): `ALERT_SMTP_USER` = that address, `ALERT_SMTP_PASSWORD` = the app
   password. Optional: `ALERT_EMAIL_TO` to send it somewhere else. Then redeploy.
3. In FLO.OS: any client → Settings → Problem emails → Send test email (Flo Media admins only).
Without these the check still runs, and problems show on Overview only.

## Page builder
1. Create an OpenRouter account, add credit, and create a key **with a monthly limit**.
2. Add it in Vercel as `OPENROUTER_API_KEY` (Production, Sensitive), then redeploy.
3. The client's site needs the page layout and `scripts/page-engine-info.mjs` (ADR 0012, decision 6).
4. Website → Page builder → Settings: list the approved facts about the company and set the monthly cap.
5. Pages are started by hand. Each one still needs a person to approve and publish it.
