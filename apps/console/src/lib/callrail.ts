import "server-only";

// CallRail API v3, read-only (ADR 0007). One key can see several accounts (an agency key) and
// each account several companies; a FLO.OS client is connected to exactly one company.
// Only call facts are kept: no caller name, number, recording or transcript is read into FLO.OS.

const API = "https://api.callrail.com/v3";
const PER_PAGE = 250; // CallRail's maximum for calls
const FIELDS = [
  "first_call", "source", "source_name", "medium", "campaign", "keywords", "landing_page_url", "lead_status", "value",
].join(",");

async function cr<T>(key: string, path: string, params: Record<string, string | number> = {}): Promise<T> {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      headers: { authorization: `Token token="${key}"`, accept: "application/json" },
      cache: "no-store",
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      continue;
    }
    // Never echo the request headers: they carry the key.
    if (!res.ok) throw new Error(`CallRail returned ${res.status}${res.status === 401 || res.status === 403 ? " (check the API key)" : ""}`);
    return (await res.json()) as T;
  }
}

type Paged = { page?: number; total_pages?: number };

async function allPages<T>(key: string, path: string, list: string, params: Record<string, string | number> = {}) {
  const out: T[] = [];
  for (let page = 1; page <= 400; page++) {
    const r = await cr<Paged & Record<string, unknown>>(key, path, { ...params, page, per_page: PER_PAGE });
    out.push(...((r[list] as T[] | undefined) ?? []));
    if (!r.total_pages || page >= r.total_pages) break;
  }
  return out;
}

export type CrCompany = { id: string; name: string; account_id: string; account_name: string; time_zone?: string };

/** Checks a key and lists the active companies it can see, across all its accounts. */
export async function listCompanies(key: string): Promise<CrCompany[]> {
  const accounts = await allPages<{ id: string; name: string }>(key, "/a.json", "accounts");
  const out: CrCompany[] = [];
  for (const a of accounts) {
    const companies = await allPages<{ id: string; name: string; status?: string; time_zone?: string }>(
      key, `/a/${a.id}/companies.json`, "companies", { status: "active" });
    for (const c of companies) out.push({ id: c.id, name: c.name, account_id: a.id, account_name: a.name, time_zone: c.time_zone });
  }
  return out;
}

export const accountRef = (c: Pick<CrCompany, "account_id" | "id">) => `${c.account_id}/${c.id}`;
export function parseRef(ref: string) {
  const [account, company] = ref.split("/");
  if (!account || !company) throw new Error("CallRail connection is missing its company");
  return { account, company };
}

export type CrCall = {
  id: string; start_time: string; direction?: string | null; answered?: boolean | null; voicemail?: boolean | null;
  duration?: number | null; first_call?: boolean | null; source?: string | null; source_name?: string | null;
  medium?: string | null; campaign?: string | null; keywords?: string | null; landing_page_url?: string | null;
  lead_status?: string | null; value?: number | string | null;
};

/** Every call to the company's tracking numbers on these days (YYYY-MM-DD, inclusive, in tz). */
export async function fetchCalls(key: string, ref: string, fromDay: string, toDay: string, tz: string): Promise<CrCall[]> {
  const { account, company } = parseRef(ref);
  return allPages<CrCall>(key, `/a/${account}/calls.json`, "calls", {
    company_id: company, start_date: fromDay, end_date: toDay, time_zone: tz,
    fields: FIELDS, sort: "start_time", order: "asc",
  });
}

const pageOnly = (u?: string | null) => {
  if (!u) return null;
  try { const x = new URL(u); return `${x.origin}${x.pathname}`; } catch { return null; } // drops click ids and UTMs
};

/** The shape store_callrail_calls() takes. */
export function mapCall(c: CrCall) {
  return {
    id: c.id,
    started_at: c.start_time,
    direction: c.direction === "outbound" ? "outbound" : "inbound",
    answered: !!c.answered,
    first_call: c.first_call ?? null,
    voicemail: !!c.voicemail,
    duration: Math.max(0, Math.round(Number(c.duration ?? 0)) || 0),
    source: c.source || c.source_name || "Unknown",
    tracker: c.source_name ?? null,
    medium: c.medium ?? null,
    campaign: c.campaign ?? null,
    keywords: c.keywords ?? null,
    landing_page: pageOnly(c.landing_page_url),
    lead_status: c.lead_status ?? null,
    value: c.value == null || c.value === "" ? null : String(c.value).replace(/[$,]/g, ""),
  };
}
