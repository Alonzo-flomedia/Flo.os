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
