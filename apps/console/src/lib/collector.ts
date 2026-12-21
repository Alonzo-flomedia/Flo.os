import "server-only";
import { createClient as createAnon } from "@supabase/supabase-js";
import { unseal } from "./crypto";
import { crawlSite } from "./crawler";
import {
  accessToken, adsAccountName, adsDaily, analyticsDaily, analyticsTop, daysAgo, gbpDaily, gbpReviews, searchDaily, searchTop,
  type GoogleProvider,
} from "./google";
import { metaAccountName, metaDaily } from "./meta";

/** Server-held scheduler secret. Only server code (cron route, checked server actions) uses it. */
export function schedulerSecret(): string {
  const s = process.env.CRON_SECRET ?? "";
  if (s.length < 32) throw new Error("CRON_SECRET is not configured");
  return s;
}

/** Public-key client with no user session: every call it makes needs the scheduler secret. */
export const schedulerDb = () =>
  createAnon(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

export type CollectTarget = {
  connection_id: string; provider: GoogleProvider | "meta_ads"; external_account_id: string;
  ciphertext: string; has_history: boolean;
};

/**
 * Pulls daily history + the 28-day top list for one connection and stores it.
 * First run backfills 90 days; later runs re-pull the last 7 (Search Console revises recent days).
 */
/**
 * Ad spend history for spend lines (ADR 0009): once per account, pull everything from Jan 1 up to
 * the start of the regular window, so monthly spend uses real figures instead of typed estimates.
 */
async function backfillAds(t: CollectTarget, regularStart: string,
  pull: (start: string, end: string) => Promise<unknown[]>, name: string) {
  const db = schedulerDb();
  const secret = schedulerSecret();
  const { data: from, error } = await db.rpc("ads_backfill_start", { p_connection: t.connection_id, p_secret: secret });
  if (error) throw new Error(`backfill check failed: ${error.message}`);
  const end = new Date(Date.parse(regularStart + "T00:00:00Z") - 864e5).toISOString().slice(0, 10);
  if (from && String(from) <= end) {
    const days = await pull(String(from), end);
    const { error: e2 } = await db.rpc("store_google_snapshot", {
      p_connection: t.connection_id, p_days: days, p_top: name ? [{ key: name }] : [],
      p_period_start: String(from), p_period_end: end, p_secret: secret,
    });
    if (e2) throw new Error(`backfill store failed: ${e2.message}`);
    await db.rpc("record_ads_history", { p_connection: t.connection_id, p_from: String(from), p_secret: secret });
  }
}

async function recordAdsHistory(t: CollectTarget, start: string) {
  await schedulerDb().rpc("record_ads_history", { p_connection: t.connection_id, p_from: start, p_secret: schedulerSecret() });
}

export async function collect(t: CollectTarget): Promise<number> {
  const db = schedulerDb();
  const secret = schedulerSecret();
  try {
    if (t.provider === "meta_ads") {
      // Meta system user keys are used directly (no refresh). Same windows as Google Ads.
      const key = unseal(t.ciphertext);
      const end = daysAgo(1), start = daysAgo(t.has_history ? 30 : 90);
      const acctName = await metaAccountName(key, t.external_account_id).catch(() => "");
      await backfillAds(t, start, (s, e) => metaDaily(key, t.external_account_id, s, e), acctName);
      const [days, name] = await Promise.all([
        metaDaily(key, t.external_account_id, start, end),
        metaAccountName(key, t.external_account_id).catch(() => ""),
      ]);
      const { data, error } = await db.rpc("store_google_snapshot", {
        p_connection: t.connection_id, p_days: days, p_top: name ? [{ key: name }] : [],
        p_period_start: start, p_period_end: end, p_secret: secret,
      });
      if (error) throw new Error(`store failed: ${error.message}`);
      await recordAdsHistory(t, start);
      return Number(data ?? 0);
    }
    const token = await accessToken(unseal(t.ciphertext));
    if (t.provider === "google_business_profile") {
      // Google revises recent days: first run backfills 90 days, later runs re-pull 14.
      const end = daysAgo(1), start = daysAgo(t.has_history ? 14 : 90);
      const [days, rv] = await Promise.all([
        gbpDaily(token, t.external_account_id, start, end),
        gbpReviews(token, t.external_account_id),
      ]);
      const { error: rerr } = await db.rpc("store_gbp_reviews", {
        p_connection: t.connection_id, p_profile: rv.profile, p_reviews: rv.reviews, p_secret: secret,
      });
      if (rerr) throw new Error(`store failed: ${rerr.message}`);
      const { data, error } = await db.rpc("store_google_snapshot", {
        p_connection: t.connection_id, p_days: days, p_top: rv.profile.title ? [{ key: rv.profile.title }] : [],
        p_period_start: start, p_period_end: end, p_secret: secret,
      });
      if (error) throw new Error(`store failed: ${error.message}`);
      return Number(data ?? 0);
    }
    if (t.provider === "google_ads") {
      // First run backfills 90 days; later runs re-pull 30 (conversions keep arriving for weeks).
      const end = daysAgo(1), start = daysAgo(t.has_history ? 30 : 90);
      const acctName = await adsAccountName(token, t.external_account_id).catch(() => "");
      await backfillAds(t, start, (s, e) => adsDaily(token, t.external_account_id, s, e), acctName);
      const [days, name] = await Promise.all([
        adsDaily(token, t.external_account_id, start, end),
        adsAccountName(token, t.external_account_id).catch(() => ""),
      ]);
      // The "top list" slot holds the account's name for Google Ads.
      const { data, error } = await db.rpc("store_google_snapshot", {
        p_connection: t.connection_id, p_days: days, p_top: name ? [{ key: name }] : [],
        p_period_start: start, p_period_end: end, p_secret: secret,
      });
      if (error) throw new Error(`store failed: ${error.message}`);
      await recordAdsHistory(t, start);
      return Number(data ?? 0);
    }
    // Search Console lags ~2-3 days; GA4 is complete through yesterday.
    const end = t.provider === "search_console" ? daysAgo(2) : daysAgo(1);
    const start = daysAgo(t.has_history ? 9 : 92);
    const topStart = t.provider === "search_console" ? daysAgo(29) : daysAgo(28);
    const [days, top] = t.provider === "search_console"
      ? await Promise.all([searchDaily(token, t.external_account_id, start, end),
                           searchTop(token, t.external_account_id, topStart, end)])
      : await Promise.all([analyticsDaily(token, t.external_account_id, start, end),
                           analyticsTop(token, t.external_account_id, topStart, end)]);
    const { data, error } = await db.rpc("store_google_snapshot", {
      p_connection: t.connection_id, p_days: days, p_top: top,
      p_period_start: topStart, p_period_end: end, p_secret: secret,
    });
    if (error) throw new Error(`store failed: ${error.message}`);
    return Number(data ?? 0);
  } catch (e) {
    const message = e instanceof Error ? e.message : "collection failed";
    await db.rpc("record_google_failure", { p_connection: t.connection_id, p_error: message, p_secret: secret });
    throw e;
  }
}

export async function scheduledTargets(): Promise<CollectTarget[]> {
  const { data, error } = await schedulerDb().rpc("scheduler_google_connections", { p_secret: schedulerSecret() });
  if (error) throw new Error(error.message);
  return (data ?? []) as CollectTarget[];
}

// ---------------------------------------------------------------------------
// Website crawls (level 1 website integration)
// ---------------------------------------------------------------------------

export async function crawlAndStore(clientId: string, websiteUrl: string, trigger: "schedule" | "manual",
                                    budgetMs = 120_000) {
  const result = await crawlSite(websiteUrl, { budgetMs });
  const { pages, ...meta } = result;
  const { error } = await schedulerDb().rpc("store_website_crawl", {
    p_client: clientId, p_crawl: { ...meta, trigger }, p_pages: pages, p_secret: schedulerSecret(),
  });
  if (error) throw new Error(`store failed: ${error.message}`);
  return result;
}

export async function websitesDue(): Promise<{ client_id: string; website_url: string }[]> {
  const { data, error } = await schedulerDb().rpc("scheduler_websites_due", { p_secret: schedulerSecret(), p_days: 7 });
  if (error) throw new Error(error.message);
  return data ?? [];
}
