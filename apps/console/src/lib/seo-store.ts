import "server-only";
import type { createClient } from "./supabase/server";
import type { GoogleProvider, TopItem } from "./google";

type DB = Awaited<ReturnType<typeof createClient>>;

type Base = { start: string; end: string; daily: number[]; historyDays: number; top: TopItem[] };
export type StoredSearch = Base & { clicks: number; impressions: number; ctr: number; position: number };
// Daily user counts can't be summed (the same person visits on several days), so we show the daily average.
export type StoredAnalytics = Base & { sessions: number; avgDailyUsers: number; keyEvents: number };

const shift = (day: string, n: number) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);

/** Trailing-28-day totals from the saved daily history (RLS scopes it to the caller's clients). */
export async function loadStored(db: DB, provider: GoogleProvider, connectionId: string)
  : Promise<StoredSearch | StoredAnalytics | null> {
  const table = provider === "search_console" ? "search_console_daily" : "ga4_daily";
  const [{ data: days, count }, { data: top }] = await Promise.all([
    db.from(table).select("*", { count: "exact" }).eq("connection_id", connectionId)
      .order("day", { ascending: false }).limit(28),
    db.from("google_top_lists").select("items").eq("connection_id", connectionId).maybeSingle(),
  ]);
  if (!days || days.length === 0) return null;
  const end = days[0].day as string;
  const start = shift(end, -27);
  const win = days.filter((d) => (d.day as string) >= start).reverse();
  const base = { start, end, historyDays: count ?? days.length, top: (top?.items ?? []) as TopItem[] };

  if (provider === "search_console") {
    const clicks = win.reduce((a, d) => a + d.clicks, 0);
    const impressions = win.reduce((a, d) => a + d.impressions, 0);
    const wpos = win.reduce((a, d) => a + Number(d.position ?? 0) * d.impressions, 0);
    return { ...base, daily: win.map((d) => d.clicks), clicks, impressions,
      ctr: impressions ? clicks / impressions : 0, position: impressions ? wpos / impressions : 0 };
  }
  return { ...base, daily: win.map((d) => d.sessions),
    sessions: win.reduce((a, d) => a + d.sessions, 0),
    avgDailyUsers: win.length ? win.reduce((a, d) => a + d.users, 0) / win.length : 0,
    keyEvents: win.reduce((a, d) => a + Number(d.key_events), 0) };
}
