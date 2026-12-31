import type { SeoWork } from "./cards";

// Wording for data problems and trends, shared by the Overview page and the morning email. Pure functions.
export type Problem = {
  client_name?: string; slug?: string; provider: string; kind: "failed" | "stale";
  last_synced_at: string | null; error: string | null;
};
export type Trend = { last7: number; base: number; change_pct: number; from_day: string; to_day: string; notable: boolean };
export type ClientAlerts = { problems: Problem[]; leads_stale: boolean; leads: Trend | null; clicks: Trend | null; seo_work?: SeoWork | null };
export type Health = { problems: Problem[]; missing_migration: string | null };

const LABEL: Record<string, string> = {
  google_ads: "Google Ads", ga4: "Google Analytics", search_console: "Search Console", meta_ads: "Meta ads",
  google_business_profile: "Google Business Profile", callrail: "CallRail", jobtread: "JobTread",
};
const ADS = "paid-media", SEO = "seo", CONN = "integrations";
/** The client page where that connection is managed. */
export const PROBLEM_PAGE: Record<string, string> = {
  google_ads: ADS, meta_ads: ADS, ga4: SEO, search_console: SEO, google_business_profile: SEO, callrail: CONN, jobtread: CONN,
};

const when = (iso: string | null, tz: string) => iso
  ? new Date(iso).toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })
  : "never";
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

export function problemText(p: Problem, tz: string): string {
  const name = LABEL[p.provider] ?? p.provider;
  return p.kind === "failed"
    ? `${name}: the last sync failed. Last good sync: ${when(p.last_synced_at, tz)}.`
    : `${name}: no new data in over 36 hours. Last good sync: ${when(p.last_synced_at, tz)}.`;
}

export function trendText(what: string, t: Trend): string {
  const n = (v: number) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 1 });
  return `${what} ${t.change_pct > 0 ? "up" : "down"} ${Math.abs(t.change_pct)}%: ${n(t.last7)} from ${day(t.from_day)} to ${day(t.to_day)}, against about ${n(t.base)} a week in the 4 weeks before.`;
}

/** Overview wording when nothing is wrong. `connected` is how many accounts the checks cover. */
export function allClearText(connected: number, a: Pick<ClientAlerts, "leads" | "clicks">): string {
  const calm = [a.leads && "leads", a.clicks && "search clicks"].filter(Boolean).join(" or ");
  return (connected > 0 ? "Every connected account is syncing." : "No data accounts are connected yet.")
    + (calm ? ` No big swings in ${calm} this past week.` : "");
}

/** The morning email, or null when everything is fine. `jobError` is a nightly step that broke. */
export function healthEmail(h: Health, opt: { tz: string; url: string; jobError?: string | null }): { subject: string; text: string } | null {
  const lines = h.problems.map((p) =>
    `- ${p.client_name}, ${problemText(p, opt.tz)}${p.error ? `\n  Reason: ${p.error}` : ""}\n  ${opt.url}/c/${p.slug}/${PROBLEM_PAGE[p.provider] ?? CONN}`);
  if (h.missing_migration) lines.push(`- A database change hasn't been run in Supabase: db/migrations/${h.missing_migration}.sql`);
  if (opt.jobError) lines.push(`- The nightly lead and result checks didn't finish.\n  Reason: ${opt.jobError}`);
  if (lines.length === 0) return null;
  return {
    subject: `FLO.OS: ${lines.length} thing${lines.length === 1 ? " needs" : "s need"} attention`,
    text: `${lines.join("\n\n")}\n\nUntil a sync works again, its numbers in FLO.OS are out of date.\nThis email only goes out on days something is wrong.\n`,
  };
}
