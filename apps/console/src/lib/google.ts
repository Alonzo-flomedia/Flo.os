import "server-only";
import { dayIn, shiftDay } from "@/lib/time";

// Read-only Google access. Each provider gets its own consent.
// SEO module: Search Console + Analytics. Paid media: Google Ads.
export const SEO_PROVIDERS = ["search_console", "ga4"] as const;
export const GOOGLE_PROVIDERS = ["search_console", "ga4", "google_ads", "google_business_profile"] as const;
export type GoogleProvider = (typeof GOOGLE_PROVIDERS)[number];
export type SeoProvider = (typeof SEO_PROVIDERS)[number];
export const isGoogleProvider = (p: unknown): p is GoogleProvider =>
  GOOGLE_PROVIDERS.includes(p as GoogleProvider);

export const GOOGLE_SCOPES: Record<GoogleProvider, string> = {
  search_console: "https://www.googleapis.com/auth/webmasters.readonly",
  ga4: "https://www.googleapis.com/auth/analytics.readonly",
  // Google offers no read-only Ads scope; FLO.OS only ever sends search (read) requests.
  google_ads: "https://www.googleapis.com/auth/adwords",
  // Google offers no read-only Business Profile scope; FLO.OS only ever sends read (GET) requests.
  google_business_profile: "https://www.googleapis.com/auth/business.manage",
};

/** Where each provider's card lives in the console. */
export const providerPage = (p: string) => (p === "google_ads" ? "paid-media" : "seo"); // Business Profile lives on SEO

export const googleConfigured = () =>
  Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.TOKEN_ENCRYPTION_KEY);

export const callbackPath = "/api/connect/google/callback";

export function authUrl(o: { redirectUri: string; state: string; challenge: string; provider: GoogleProvider }) {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: o.redirectUri,
    response_type: "code",
    scope: `openid email ${GOOGLE_SCOPES[o.provider]}`,
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "false",
    state: o.state,
    code_challenge: o.challenge,
    code_challenge_method: "S256",
  }).toString();
  return u.toString();
}

async function tokenRequest(body: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      ...body,
    }),
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google sign-in failed: ${json.error_description ?? json.error ?? res.status}`);
  return json as { access_token: string; refresh_token?: string; id_token?: string; scope?: string };
}

export const exchangeCode = (code: string, redirectUri: string, verifier: string) =>
  tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier });

export const accessToken = async (refreshToken: string) =>
  (await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken })).access_token;

export async function revoke(token: string) {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: "POST" })
    .catch(() => undefined);
}

/** Email claim from an id_token received directly from Google's token endpoint over TLS. */
export function emailFromIdToken(idToken?: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(idToken!.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.email === "string" ? payload.email : null;
  } catch {
    return null;
  }
}

async function call<T>(url: string, token: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store", // per-user tokens: never share cached responses
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message ?? `Google API error ${res.status}`);
  return json as T;
}

export type Option = { id: string; label: string };

export async function listSites(token: string): Promise<Option[]> {
  const r = await call<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>(
    "https://www.googleapis.com/webmasters/v3/sites", token);
  return (r.siteEntry ?? [])
    .filter((s) => s.permissionLevel !== "siteUnverifiedUser")
    .map((s) => ({ id: s.siteUrl, label: s.siteUrl.replace(/^sc-domain:/, "Domain: ") }));
}

export async function listProperties(token: string): Promise<Option[]> {
  const r = await call<{ accountSummaries?: { displayName: string; propertySummaries?: { property: string; displayName: string }[] }[] }>(
    "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200", token);
  return (r.accountSummaries ?? []).flatMap((a) =>
    (a.propertySummaries ?? []).map((p) => ({ id: p.property, label: `${p.displayName} (${a.displayName})` })));
}


export type SearchSummary = {
  start: string; end: string;
  clicks: number; impressions: number; ctr: number; position: number;
  top: { key: string; clicks: number; impressions: number }[];
};

export async function searchSummary(token: string, siteUrl: string): Promise<SearchSummary> {
  // Search Console data lags 2–3 days; use the last 28 complete days.
  const end = shiftDay(dayIn(), -3), start = shiftDay(end, -27);
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  type R = { rows?: { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number }[] };
  const range = { startDate: start, endDate: end };
  const [tot, top] = await Promise.all([
    call<R>(url, token, { ...range, rowLimit: 1 }),
    call<R>(url, token, { ...range, dimensions: ["query"], rowLimit: 5 }),
  ]);
  const t = tot.rows?.[0];
  return {
    start: range.startDate, end: range.endDate,
    clicks: t?.clicks ?? 0, impressions: t?.impressions ?? 0, ctr: t?.ctr ?? 0, position: t?.position ?? 0,
    top: (top.rows ?? []).map((r) => ({ key: r.keys?.[0] ?? "", clicks: r.clicks, impressions: r.impressions })),
  };
}

export type AnalyticsSummary = {
  sessions: number; users: number; keyEvents: number;
  top: { key: string; sessions: number }[];
};

export async function analyticsSummary(token: string, property: string): Promise<AnalyticsSummary> {
  const url = `https://analyticsdata.googleapis.com/v1beta/${property}:runReport`;
  type R = { rows?: { dimensionValues?: { value: string }[]; metricValues: { value: string }[] }[] };
  const dateRanges = [{ startDate: "28daysAgo", endDate: "yesterday" }];
  const [tot, top] = await Promise.all([
    call<R>(url, token, { dateRanges, metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "keyEvents" }] }),
    call<R>(url, token, {
      dateRanges, dimensions: [{ name: "pagePath" }], metrics: [{ name: "sessions" }],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 5,
    }),
  ]);
  const m = tot.rows?.[0]?.metricValues ?? [];
  return {
    sessions: Number(m[0]?.value ?? 0), users: Number(m[1]?.value ?? 0), keyEvents: Number(m[2]?.value ?? 0),
    top: (top.rows ?? []).map((r) => ({ key: r.dimensionValues?.[0]?.value ?? "", sessions: Number(r.metricValues[0]?.value ?? 0) })),
  };
}

// ---------------------------------------------------------------------------
// Daily history (stored by the scheduler; the SEO page reads the stored copy).
// ---------------------------------------------------------------------------
export type DayRow = Record<string, string | number | null> & { day: string };
export type TopItem = { key: string; clicks?: number; impressions?: number; sessions?: number };

export async function searchDaily(token: string, siteUrl: string, start: string, end: string): Promise<DayRow[]> {
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const r = await call<{ rows?: { keys?: string[]; clicks: number; impressions: number; position: number }[] }>(
    url, token, { startDate: start, endDate: end, dimensions: ["date"], rowLimit: 1000 });
  return (r.rows ?? []).map((x) => ({
    day: x.keys?.[0] ?? "", clicks: Math.round(x.clicks), impressions: Math.round(x.impressions),
    position: Number(x.position.toFixed(2)),
  }));
}

export async function searchTop(token: string, siteUrl: string, start: string, end: string): Promise<TopItem[]> {
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const r = await call<{ rows?: { keys?: string[]; clicks: number; impressions: number }[] }>(
    url, token, { startDate: start, endDate: end, dimensions: ["query"], rowLimit: 10 });
  return (r.rows ?? []).map((x) => ({ key: x.keys?.[0] ?? "", clicks: x.clicks, impressions: x.impressions }));
}

const gaDay = (v: string) => `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;

export async function analyticsDaily(token: string, property: string, start: string, end: string): Promise<DayRow[]> {
  type R = { rows?: { dimensionValues: { value: string }[]; metricValues: { value: string }[] }[] };
  const r = await call<R>(`https://analyticsdata.googleapis.com/v1beta/${property}:runReport`, token, {
    dateRanges: [{ startDate: start, endDate: end }], dimensions: [{ name: "date" }],
    metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "keyEvents" }], limit: 1000,
  });
  return (r.rows ?? []).map((x) => ({
    day: gaDay(x.dimensionValues[0].value), sessions: Number(x.metricValues[0].value),
    users: Number(x.metricValues[1].value), key_events: Number(x.metricValues[2].value),
  }));
}

export async function analyticsTop(token: string, property: string, start: string, end: string): Promise<TopItem[]> {
  type R = { rows?: { dimensionValues: { value: string }[]; metricValues: { value: string }[] }[] };
  const r = await call<R>(`https://analyticsdata.googleapis.com/v1beta/${property}:runReport`, token, {
    dateRanges: [{ startDate: start, endDate: end }], dimensions: [{ name: "pagePath" }],
    metrics: [{ name: "sessions" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 10,
  });
  return (r.rows ?? []).map((x) => ({ key: x.dimensionValues[0].value, sessions: Number(x.metricValues[0].value) }));
}

export const isoDay = (d: Date) => dayIn(d);
export const daysAgo = (n: number) => shiftDay(dayIn(), -n); // Pacific calendar days

// ---------------------------------------------------------------------------
// Google Ads (read only: only GoogleAdsService search requests, never mutate).
// Access level belongs to the Cloud project behind GOOGLE_CLIENT_ID; developer tokens are retired.
// ---------------------------------------------------------------------------
const ADS = "https://googleads.googleapis.com/v26";

/** "1234567890" or "1234567890:9876543210" (customer : manager it's reached through). */
export function parseAdsAccount(id: string) {
  const m = /^([0-9]{10})(?::([0-9]{10}))?$/.exec(id);
  if (!m) throw new Error("Not a Google Ads account id");
  return { customer: m[1], login: m[2] ?? null };
}
const dashed = (id: string) => `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}`;

async function adsSearch<T>(token: string, customer: string, login: string | null, query: string): Promise<T[]> {
  const res = await fetch(`${ADS}/customers/${customer}/googleAds:searchStream`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`, "content-type": "application/json",
      ...(login ? { "login-customer-id": login } : {}),
    },
    body: JSON.stringify({ query }),
    cache: "no-store",
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = Array.isArray(json) ? json[0]?.error : json?.error;
    const detail = e?.details?.[0]?.errors?.[0]?.message;
    throw new Error(`Google Ads: ${detail ?? e?.message ?? `error ${res.status}`}`);
  }
  return (Array.isArray(json) ? json : []).flatMap((chunk: { results?: T[] }) => chunk.results ?? []);
}

/** Ad accounts this Google login can read: its own accounts, plus client accounts under a manager. */
export async function listAdsAccounts(token: string): Promise<Option[]> {
  const res = await fetch(`${ADS}/customers:listAccessibleCustomers`, {
    headers: { authorization: `Bearer ${token}` }, cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google Ads: ${json?.error?.message ?? `error ${res.status}`}`);
  const ids = ((json.resourceNames ?? []) as string[]).map((r) => r.split("/")[1]).filter((x) => /^[0-9]{10}$/.test(x)).slice(0, 20);

  const out: Option[] = [];
  const seen = new Set<string>();
  type Cust = { customer: { id: string; descriptiveName?: string; manager?: boolean } };
  type Child = { customerClient: { id: string; descriptiveName?: string; manager?: boolean; status?: string } };
  for (const id of ids) {
    let me: Cust["customer"] | undefined;
    try {
      me = (await adsSearch<Cust>(token, id, null, "SELECT customer.id, customer.descriptive_name, customer.manager FROM customer LIMIT 1"))[0]?.customer;
    } catch { continue; } // cancelled or not enabled accounts can't be read
    if (!me) continue;
    if (!me.manager) {
      if (!seen.has(id)) { seen.add(id); out.push({ id, label: `${me.descriptiveName || "Unnamed account"} (${dashed(id)})` }); }
      continue;
    }
    try {
      const kids = await adsSearch<Child>(token, id, id,
        "SELECT customer_client.id, customer_client.descriptive_name, customer_client.manager, customer_client.status " +
        "FROM customer_client WHERE customer_client.level = 1 AND customer_client.manager = FALSE");
      for (const k of kids) {
        const c = k.customerClient;
        if (c.status && c.status !== "ENABLED") continue;
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push({ id: `${c.id}:${id}`, label: `${c.descriptiveName || "Unnamed account"} (${dashed(c.id)}) · via ${me.descriptiveName || dashed(id)}` });
      }
    } catch { /* a manager with no readable clients */ }
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

/** The ad account's own name, shown on its report card. */
export async function adsAccountName(token: string, account: string): Promise<string> {
  const { customer, login } = parseAdsAccount(account);
  const r = await adsSearch<{ customer: { descriptiveName?: string } }>(token, customer, login,
    "SELECT customer.descriptive_name FROM customer LIMIT 1");
  return r[0]?.customer?.descriptiveName ?? "";
}

/** Daily results per campaign for the period (account's own time zone and currency). */
export async function adsDaily(token: string, account: string, start: string, end: string): Promise<DayRow[]> {
  const { customer, login } = parseAdsAccount(account);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw new Error("bad date");
  type R = {
    segments: { date: string };
    campaign: { id: string; name?: string; status?: string; advertisingChannelType?: string };
    customer?: { currencyCode?: string };
    metrics?: { costMicros?: string; impressions?: string; clicks?: string; conversions?: number; conversionsValue?: number };
  };
  const rows = await adsSearch<R>(token, customer, login,
    "SELECT segments.date, campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, " +
    "customer.currency_code, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, " +
    `metrics.conversions_value FROM campaign WHERE segments.date BETWEEN '${start}' AND '${end}'`);
  return rows
    .map((r) => ({
      day: r.segments.date,
      campaign_id: r.campaign.id,
      campaign_name: r.campaign.name ?? "",
      campaign_status: r.campaign.status ?? null,
      channel: r.campaign.advertisingChannelType ?? null,
      currency: r.customer?.currencyCode ?? null,
      cost: Math.round(Number(r.metrics?.costMicros ?? 0) / 10_000) / 100,
      impressions: Number(r.metrics?.impressions ?? 0),
      clicks: Number(r.metrics?.clicks ?? 0),
      conversions: Math.round(Number(r.metrics?.conversions ?? 0) * 100) / 100,
      conversions_value: Math.round(Number(r.metrics?.conversionsValue ?? 0) * 100) / 100,
    }))
    .filter((r) => r.cost > 0 || r.impressions > 0 || r.clicks > 0 || r.conversions > 0);
}

// ---------------------------------------------------------------------------
// Google Business Profile (read only: GET requests only, never posts, replies or edits).
// Needs Google's Basic API Access for the Cloud project; until then every call is refused.
// A location is stored as "<account id>/<location id>".
// ---------------------------------------------------------------------------
export function parseGbpLocation(id: string) {
  const m = /^([0-9]{1,30})\/([0-9]{1,30})$/.exec(id);
  if (!m) throw new Error("Not a Business Profile location id");
  return { account: m[1], location: m[2] };
}

async function gbpGet<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg: string = json?.error?.message ?? "";
    if (res.status === 429 || /quota/i.test(msg)) {
      throw new Error("Google hasn't approved Business Profile access for FLO.OS yet (the request is under review). Data will start once it's approved.");
    }
    if (/has not been used|is disabled|not been enabled/i.test(msg)) {
      throw new Error("A Business Profile API is switched off in the FLO OS Google Cloud project. Turn it on in APIs & Services → Library.");
    }
    throw new Error(`Business Profile: ${msg || `error ${res.status}`}`);
  }
  return json as T;
}

/** Locations this Google login manages, across all its Business Profile accounts. */
export async function listGbpLocations(token: string): Promise<Option[]> {
  type A = { accounts?: { name: string; accountName?: string }[]; nextPageToken?: string };
  type L = { locations?: { name: string; title?: string; storefrontAddress?: { locality?: string; administrativeArea?: string } }[]; nextPageToken?: string };
  const accounts: { id: string; name: string }[] = [];
  let page = "";
  for (let i = 0; i < 5; i++) {
    const r = await gbpGet<A>(`https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`, token);
    for (const a of r.accounts ?? []) {
      const id = a.name.split("/")[1];
      if (/^[0-9]{1,30}$/.test(id)) accounts.push({ id, name: a.accountName ?? "" });
    }
    if (!r.nextPageToken) break;
    page = r.nextPageToken;
  }
  const out: Option[] = [];
  const seen = new Set<string>();
  for (const a of accounts.slice(0, 20)) {
    let lp = "";
    for (let i = 0; i < 5; i++) {
      const r = await gbpGet<L>(`https://mybusinessbusinessinformation.googleapis.com/v1/accounts/${a.id}/locations` +
        `?readMask=name,title,storefrontAddress&pageSize=100${lp ? `&pageToken=${encodeURIComponent(lp)}` : ""}`, token);
      for (const l of r.locations ?? []) {
        const loc = l.name.split("/")[1];
        if (!/^[0-9]{1,30}$/.test(loc) || seen.has(loc)) continue;
        seen.add(loc);
        const place = [l.storefrontAddress?.locality, l.storefrontAddress?.administrativeArea].filter(Boolean).join(", ");
        out.push({ id: `${a.id}/${loc}`, label: `${l.title || "Unnamed location"}${place ? ` · ${place}` : ""}` });
      }
      if (!r.nextPageToken) break;
      lp = r.nextPageToken;
    }
  }
  return out.sort((x, y) => x.label.localeCompare(y.label));
}

const GBP_METRICS: Record<string, string> = {
  BUSINESS_IMPRESSIONS_DESKTOP_SEARCH: "search_views", BUSINESS_IMPRESSIONS_MOBILE_SEARCH: "search_views",
  BUSINESS_IMPRESSIONS_DESKTOP_MAPS: "maps_views", BUSINESS_IMPRESSIONS_MOBILE_MAPS: "maps_views",
  CALL_CLICKS: "calls", WEBSITE_CLICKS: "website_clicks", BUSINESS_DIRECTION_REQUESTS: "directions",
  BUSINESS_CONVERSATIONS: "messages", BUSINESS_BOOKINGS: "bookings",
};

/** Daily profile results. Days Google has no numbers for yet are left out. */
export async function gbpDaily(token: string, account: string, start: string, end: string): Promise<DayRow[]> {
  const { location } = parseGbpLocation(account);
  const [s, e] = [start, end].map((d) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) throw new Error("bad date");
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  });
  const q = new URLSearchParams();
  for (const k of Object.keys(GBP_METRICS)) q.append("dailyMetrics", k);
  q.set("dailyRange.startDate.year", String(s.y)); q.set("dailyRange.startDate.month", String(s.m)); q.set("dailyRange.startDate.day", String(s.d));
  q.set("dailyRange.endDate.year", String(e.y)); q.set("dailyRange.endDate.month", String(e.m)); q.set("dailyRange.endDate.day", String(e.d));
  type R = { multiDailyMetricTimeSeries?: { dailyMetricTimeSeries?: {
    dailyMetric: string; timeSeries?: { datedValues?: { date: { year: number; month: number; day: number }; value?: string }[] };
  }[] }[] };
  const r = await gbpGet<R>(`https://businessprofileperformance.googleapis.com/v1/locations/${location}:fetchMultiDailyMetricsTimeSeries?${q}`, token);
  const days = new Map<string, DayRow>();
  for (const group of r.multiDailyMetricTimeSeries ?? []) {
    for (const series of group.dailyMetricTimeSeries ?? []) {
      const col = GBP_METRICS[series.dailyMetric];
      if (!col) continue;
      for (const v of series.timeSeries?.datedValues ?? []) {
        if (v.value === undefined) continue; // no number for that day
        const day = `${v.date.year}-${String(v.date.month).padStart(2, "0")}-${String(v.date.day).padStart(2, "0")}`;
        if (day < start || day > end) continue;
        const row = days.get(day) ?? { day, search_views: 0, maps_views: 0, calls: 0, website_clicks: 0, directions: 0, messages: 0, bookings: 0 };
        row[col] = Number(row[col] ?? 0) + Number(v.value);
        days.set(day, row);
      }
    }
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export type GbpReview = { review_id: string; rating: number | null; comment: string; created_at: string | null; updated_at: string | null; replied: boolean };

/** The location's name, overall score and latest reviews (up to 200). Reviewer names aren't kept. */
export async function gbpReviews(token: string, account: string) {
  const { account: acc, location } = parseGbpLocation(account);
  const stars: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
  type R = { reviews?: { reviewId: string; starRating?: string; comment?: string; createTime?: string; updateTime?: string; reviewReply?: unknown }[];
    averageRating?: number; totalReviewCount?: number; nextPageToken?: string };
  const info = await gbpGet<{ title?: string }>(`https://mybusinessbusinessinformation.googleapis.com/v1/locations/${location}?readMask=title`, token);
  const reviews: GbpReview[] = [];
  let average: number | null = null, total: number | null = null, page = "";
  for (let i = 0; i < 4; i++) {
    const r = await gbpGet<R>(`https://mybusiness.googleapis.com/v4/accounts/${acc}/locations/${location}/reviews?pageSize=50` +
      `&orderBy=${encodeURIComponent("updateTime desc")}${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`, token);
    if (i === 0) { average = r.averageRating ?? null; total = r.totalReviewCount ?? null; }
    for (const x of r.reviews ?? []) {
      reviews.push({
        review_id: x.reviewId, rating: stars[x.starRating ?? ""] ?? null, comment: (x.comment ?? "").slice(0, 5000),
        created_at: x.createTime ?? null, updated_at: x.updateTime ?? null, replied: Boolean(x.reviewReply),
      });
    }
    if (!r.nextPageToken) break;
    page = r.nextPageToken;
  }
  return { profile: { title: info.title ?? "", average_rating: average, total_reviews: total }, reviews };
}
