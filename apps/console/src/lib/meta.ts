import "server-only";
import type { DayRow, Option } from "./google";

// Read-only Meta Marketing API access with a system user key (ads_read). Only GET requests.
const GRAPH = "https://graph.facebook.com/v25.0";

async function get<T>(token: string, path: string, params: Record<string, string> = {}): Promise<T> {
  const u = new URL(path.startsWith("https://") ? path : `${GRAPH}/${path}`);
  if (!path.startsWith("https://")) for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  if (u.origin !== "https://graph.facebook.com") throw new Error("Meta: unexpected address");
  const res = await fetch(u, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.error) throw new Error(`Meta: ${json?.error?.message ?? `error ${res.status}`}`);
  return json as T;
}

/** Follows Meta's "next" links (same host only), up to a page limit. */
async function all<T>(token: string, path: string, params: Record<string, string>, maxPages = 50): Promise<T[]> {
  const out: T[] = [];
  let page = await get<{ data?: T[]; paging?: { next?: string } }>(token, path, params);
  for (let i = 0; ; i++) {
    out.push(...(page.data ?? []));
    if (!page.paging?.next || i >= maxPages) break;
    page = await get(token, page.paging.next);
  }
  return out;
}

/** Ad accounts the key can read (active ones). */
export async function listMetaAccounts(token: string): Promise<Option[]> {
  type A = { id: string; name?: string; account_status?: number; business?: { name?: string } };
  const list = await all<A>(token, "me/adaccounts", { fields: "id,name,account_status,business{name}", limit: "200" }, 5);
  return list
    .filter((a) => /^act_[0-9]{1,20}$/.test(a.id) && (a.account_status === undefined || a.account_status === 1))
    .map((a) => ({ id: a.id, label: `${a.name || "Unnamed account"} (${a.id.slice(4)})${a.business?.name ? ` · ${a.business.name}` : ""}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export async function metaAccountName(token: string, account: string): Promise<string> {
  if (!/^act_[0-9]{1,20}$/.test(account)) throw new Error("Not a Meta ad account id");
  return (await get<{ name?: string }>(token, account, { fields: "name" })).name ?? "";
}

const LEAD_TOTAL = "lead";
const LEAD_PARTS = ["onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "onsite_web_lead"];

/** Daily results per campaign (the ad account's time zone and currency). */
export async function metaDaily(token: string, account: string, start: string, end: string): Promise<DayRow[]> {
  if (!/^act_[0-9]{1,20}$/.test(account)) throw new Error("Not a Meta ad account id");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw new Error("bad date");
  type R = {
    date_start: string; campaign_id: string; campaign_name?: string; objective?: string; account_currency?: string;
    spend?: string; impressions?: string; inline_link_clicks?: string; actions?: { action_type: string; value: string }[];
  };
  const rows = await all<R>(token, `${account}/insights`, {
    level: "campaign", time_increment: "1", limit: "500",
    time_range: JSON.stringify({ since: start, until: end }),
    fields: "campaign_id,campaign_name,objective,account_currency,spend,impressions,inline_link_clicks,actions",
  });
  return rows
    .map((r) => {
      const acts = new Map((r.actions ?? []).map((a) => [a.action_type, Number(a.value) || 0]));
      const leads = acts.has(LEAD_TOTAL) ? acts.get(LEAD_TOTAL)! : LEAD_PARTS.reduce((s, k) => s + (acts.get(k) ?? 0), 0);
      return {
        day: r.date_start, campaign_id: r.campaign_id, campaign_name: r.campaign_name ?? "",
        objective: r.objective ?? null, currency: r.account_currency ?? null,
        spend: Math.round(Number(r.spend ?? 0) * 100) / 100,
        impressions: Number(r.impressions ?? 0), link_clicks: Number(r.inline_link_clicks ?? 0),
        leads: Math.round(leads * 100) / 100,
      };
    })
    .filter((r) => /^[0-9]{1,24}$/.test(r.campaign_id) && (r.spend > 0 || r.impressions > 0 || r.link_clicks > 0 || r.leads > 0));
}
