import "server-only";

// Read-only Google access for the SEO module. Each provider gets its own consent.
export const GOOGLE_PROVIDERS = ["search_console", "ga4"] as const;
export type GoogleProvider = (typeof GOOGLE_PROVIDERS)[number];
export const isGoogleProvider = (p: unknown): p is GoogleProvider =>
  GOOGLE_PROVIDERS.includes(p as GoogleProvider);

export const GOOGLE_SCOPES: Record<GoogleProvider, string> = {
  search_console: "https://www.googleapis.com/auth/webmasters.readonly",
  ga4: "https://www.googleapis.com/auth/analytics.readonly",
};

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

const day = (d: Date) => d.toISOString().slice(0, 10); // server runs in UTC

export type SearchSummary = {
  start: string; end: string;
  clicks: number; impressions: number; ctr: number; position: number;
  top: { key: string; clicks: number; impressions: number }[];
};

export async function searchSummary(token: string, siteUrl: string): Promise<SearchSummary> {
  // Search Console data lags 2–3 days; use the last 28 complete days.
  const end = new Date(Date.now() - 3 * 864e5), start = new Date(end.getTime() - 27 * 864e5);
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  type R = { rows?: { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number }[] };
  const range = { startDate: day(start), endDate: day(end) };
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

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const daysAgo = (n: number) => isoDay(new Date(Date.now() - n * 864e5));
