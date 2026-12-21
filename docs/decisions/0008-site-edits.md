# ADR 0008 — Website fixes through Base44, approved by a person

**Date:** 2026-12-20 · **Status:** accepted (phase 1)

Level 3 of ADR 0004, for client websites built on Base44.

- **Connection.** Staff paste a Base44 personal access token limited to the one app (Full access)
  and the app's link. The console checks it against that app, encrypts it (`seal`), and stores
  only the ciphertext (`connect_api_key`, provider `base44`, account = app id). Connecting
  changes nothing on the site.
- **Fixes are proposals.** `site_edits` holds each fix: a title, the reason, the page, one file,
  and a list of exact text replacements (`old_text` → `new_text`, both non-empty and different).
  Phase 1: Claude drafts fixes when asked, through `app.draft_site_edit()`, which only the
  database owner can run. The console cannot create fixes. Later a drafting job may call the
  same function; approval stays mandatory.
- **Only page content.** The file must be under `src/pages`, `src/components`, `src/data`,
  `public/` (top level), or be `index.html`, and its path must not mention sign-in, admin,
  secrets or tokens. Server functions, data models, settings and packages are out of reach.
- **Steps, each started by a person (staff only):**
  1. *Approve and apply:* dry run (is the text still there?) → Base44 checkpoint
     "FLO.OS: before fix #N" → the exact edits (all or nothing) → checkpoint "FLO.OS fix #N".
     The live site is unchanged.
  2. *Preview:* a single-use Base44 preview link of the editor's current version.
  3. *Publish (site-wide):* a fresh checkpoint of the editor's version is deployed. Base44
     publishes whole versions, so every applied fix goes live together. Saved Base44 versions
     made outside FLO.OS after the live one are listed as a warning first, since they go live too.
  4. *Undo:* the replacements in reverse; if the fix was live, the site is published again
     (taking any other applied fixes live with it). If the text changed since, undo refuses and
     points to the "before" checkpoint in Base44's version history.
- **State machine in the database.** `decide_site_edit` / `publish_site_edits` move a fix into a
  transient state (`applying`, `publishing`, `undoing`) under the user's own permission, with a
  row lock, and only one step per client at a time. `record_site_edit` (scheduler secret) records
  the outcome: success moves forward; failure returns to the previous state (`failed` for a failed
  apply). A step that never reports back can be reset after 10 minutes. Who approved, published
  and undid, and when, is kept.
- **Base44's own AI.** FLO.OS refuses to start a step while the app's status is `processing`.
- **Known limits.** The sandbox edit API is in beta. If Base44 fails after an undo's text change
  but before its checkpoint, the fix shows its old state with the error; the text is already
  restored. Uncheckpointed edits made by others in the Base44 editor can't be detected and would
  be included in a publish.
- **Not yet:** drafting by FLO.OS itself (needs an AI key and its own review), new pages, and
  other site builders.

## Phase 2: code (2026-12-20)

- **Wider reach.** A fix may change any file under `src/`, `public/` or `scripts/` (one level),
  plus `index.html`, `package.json` and `vite.config.js`, and may create a new file (`kind =
  'create'`, undone by deleting it).
- **Still locked, whatever is approved:** `base44/` (server functions, data models, workflows),
  `src/api/`, and any path naming sign-in, admin, secrets, tokens, payments, lead forms,
  conversion tracking or attribution. Mistakes there break leads or ad tracking silently.
- **Build check.** After every apply and undo, the console builds the site in Base44's workspace
  (into a throwaway folder). Changes to build scripts, `package.json` or `vite.config.js` run the
  full build with its generators; others run the bundler only. If it fails, the change is taken
  back out and the fix fails with the build's output, so a broken site can't be published.
- **SEO settings (phase 3).** A fix of kind `seo` changes one title or description in Base44's
  SEO settings: the home page (`seo:home_title`, `seo:home_description`) or a page type
  (`seo:pages.<Name>.title|description`). It checks the setting still holds the value the fix
  expects before saving. Base44 applies settings live at once (no draft), so approval takes it
  live, and the console labels the button that way. Undo restores the old value. Base44's
  documented API sets one title per page *type*, not per address, so this can't give each city
  page its own title in the server HTML.
- **Approval panel.** The Website page shows drafts waiting for approval in a right-hand panel
  (staff only), with the same approve / reject actions as the Website fixes page.
