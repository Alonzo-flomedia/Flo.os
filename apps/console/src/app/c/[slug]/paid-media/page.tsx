import { allRows } from "@/lib/all-rows";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { AccountCards, PAID_MEDIA } from "@/components/AccountCards";
import { tokenFor, type ConnRow } from "@/lib/connections";
import { unseal } from "@/lib/crypto";
import { googleConfigured, listAdsAccounts, daysAgo, type Option } from "@/lib/google";
import { listMetaAccounts } from "@/lib/meta";
import { whenIn } from "@/lib/time";
import { addAdsAccount, chooseAdsAccount, connectMeta, disconnectAds, refreshAds } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const ERRORS: Record<string, string> = {
  denied: "Only Flo Media staff can do that.",
  not_configured: "Google connections aren't switched on yet. Flo Media needs to finish the Google setup.",
  no_refresh: "Google didn't grant ongoing access. Please try connecting again.",
  scope: "Google Ads access wasn't granted, so nothing was connected. Please allow access when asked.",
  state: "That sign-in link expired. Please try connecting again.",
  google: "Google sign-in didn't complete. Please try again.",
  save: "Couldn't save that. Please try again.",
  taken: "That ad account is already connected for this client.",
  provider: "Unknown connection type.",
  meta_key: "Meta didn't accept that key. Copy the whole system user key (with ads_read) and try again.",
  meta_none: "That key works but can't see any active ad accounts. In Business settings, give the system user access to the ad account.",
};

type Provider = "google_ads" | "meta_ads";
type Row = { connection_id: string; campaign_id: string; name: string; status: string | null; type: string | null;
  currency: string | null; spend: number; impressions: number; clicks: number; results: number };
type DB = Awaited<ReturnType<typeof requireUser>>["supabase"];

const LABELS: Record<Provider, { title: string; clicks: string; results: string; per: string; note: string }> = {
  google_ads: { title: "Google Ads", clicks: "Clicks", results: "Conversions", per: "Cost per conversion",
    note: "Conversions are as Google Ads counts them (the account's conversion actions), not leads in the lead ledger." },
  meta_ads: { title: "Meta", clicks: "Link clicks", results: "Leads", per: "Cost per lead",
    note: "Leads are as Meta counts them (lead forms and website lead events), not leads in the lead ledger." },
};
const TYPES: Record<string, string> = {
  SEARCH: "Search", PERFORMANCE_MAX: "Performance Max", DISPLAY: "Display", VIDEO: "Video",
  LOCAL_SERVICES: "Local Services", SHOPPING: "Shopping", DEMAND_GEN: "Demand Gen", LOCAL: "Local", SMART: "Smart",
  OUTCOME_LEADS: "Leads", OUTCOME_TRAFFIC: "Traffic", OUTCOME_AWARENESS: "Awareness", OUTCOME_ENGAGEMENT: "Engagement",
  OUTCOME_SALES: "Sales", OUTCOME_APP_PROMOTION: "App promotion", LEAD_GENERATION: "Leads", LINK_CLICKS: "Traffic",
  CONVERSIONS: "Conversions", REACH: "Reach", BRAND_AWARENESS: "Awareness", MESSAGES: "Messages",
};
const n = (v: number) => Math.round(v).toLocaleString("en-US");
const one = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 1 });
const shownId = (p: Provider, id: string) =>
  p === "meta_ads" ? id.replace(/^act_/, "") : id.split(":")[0].replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3");
const sameAccount = (id: string) => id.split(":")[0];

async function options(db: DB, p: Provider, connId: string, taken: Set<string>) {
  try {
    let list: Option[];
    if (p === "google_ads") list = await listAdsAccounts(await tokenFor(db, connId));
    else {
      const { data, error } = await db.rpc("connection_ciphertext", { p_connection: connId });
      if (error || typeof data !== "string") throw new Error("Connection key unavailable");
      list = await listMetaAccounts(unseal(data));
    }
    return { list: list.filter((o) => !taken.has(sameAccount(o.id))) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't reach the ad platform" };
  }
}

async function load(db: DB, clientId: string, p: Provider, adding: boolean) {
  const { data } = await db.from("connections")
    .select("id, provider, external_account_id, status, last_synced_at, last_error")
    .eq("client_id", clientId).eq("provider", p).neq("status", "disabled").order("created_at");
  const conns = (data ?? []) as unknown as ConnRow[];
  const pending = conns.find((c) => c.external_account_id === "unselected");
  const accounts = conns.filter((c) => c.external_account_id !== "unselected");
  const taken = new Set(accounts.map((c) => sameAccount(c.external_account_id)));
  return {
    pending, accounts,
    pick: pending ? await options(db, p, pending.id, taken) : null,
    add: adding && accounts.length > 0 && !pending ? await options(db, p, accounts[0].id, taken) : null,
  };
}

async function reports(db: DB, ids: string[], start: string, end: string) {
  if (ids.length === 0) return { rows: [] as Row[], names: new Map<string, string>() };
  type G = { connection_id: string; campaign_id: string; campaign_name: string; campaign_status: string | null; channel: string | null; currency: string | null; cost: number; impressions: number; clicks: number; conversions: number };
  type M = { connection_id: string; campaign_id: string; campaign_name: string; objective: string | null; currency: string | null; spend: number; impressions: number; link_clicks: number; leads: number };
  const [g, m, t] = await Promise.all([
    allRows<G>((from, to) => db.from("google_ads_daily").select("connection_id, campaign_id, campaign_name, campaign_status, channel, currency, cost, impressions, clicks, conversions")
      .in("connection_id", ids).gte("day", start).lte("day", end)
      .order("connection_id").order("day").order("campaign_id").range(from, to)),
    allRows<M>((from, to) => db.from("meta_ads_daily").select("connection_id, campaign_id, campaign_name, objective, currency, spend, impressions, link_clicks, leads")
      .in("connection_id", ids).gte("day", start).lte("day", end)
      .order("connection_id").order("day").order("campaign_id").range(from, to)),
    db.from("google_top_lists").select("connection_id, items").in("connection_id", ids),
  ]);
  const rows: Row[] = [
    ...g.map((r) => ({ connection_id: r.connection_id, campaign_id: r.campaign_id, name: r.campaign_name, status: r.campaign_status, type: r.channel,
      currency: r.currency, spend: Number(r.cost), impressions: Number(r.impressions), clicks: Number(r.clicks), results: Number(r.conversions) })),
    ...m.map((r) => ({ connection_id: r.connection_id, campaign_id: r.campaign_id, name: r.campaign_name, status: null, type: r.objective,
      currency: r.currency, spend: Number(r.spend), impressions: Number(r.impressions), clicks: Number(r.link_clicks), results: Number(r.leads) })),
  ];
  const names = new Map(((t.data ?? []) as { connection_id: string; items: { key?: string }[] }[])
    .map((x) => [x.connection_id, x.items?.[0]?.key ?? ""]));
  return { rows, names };
}

export default async function PaidMedia({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ error?: string; add?: string }>;
}) {
  const [{ slug }, { error, add }] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  const { supabase } = await requireUser();
  const staff = canOperate(role);
  // Ad spend is financial data (ADR 0009, answer C): without the switch the tables are empty in RLS too.
  const { data: fin } = await supabase.rpc("my_financials", { p_client: client.id });
  if (fin !== true) {
    return (
      <>
        <h1>Paid media</h1>
        <p className="sub">{client.name}</p>
        <section className="card"><p className="empty">Ad spend is only shown to people with the financials permission. Ask your Flo Media contact if you need it.</p></section>
      </>
    );
  }
  const configured = googleConfigured();

  const [gads, meta] = await Promise.all([
    load(supabase, client.id, "google_ads", add === "google_ads"),
    load(supabase, client.id, "meta_ads", add === "meta_ads" && staff),
  ]);
  const start = daysAgo(30), end = daysAgo(1);
  const { rows, names } = await reports(supabase, [...gads.accounts, ...meta.accounts].map((c) => c.id), start, end);

  const base = `/c/${encodeURIComponent(slug)}/paid-media`;
  const googleHref = `/api/connect/google/start?client=${encodeURIComponent(slug)}&provider=google_ads`;
  const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;
  const others = PAID_MEDIA.filter((c) => c.name !== "Google Ads" && c.name !== "Meta Business Suite");
  const report = (p: Provider, c: ConnRow) => (
    <AccountReport key={c.id} provider={p} conn={c} name={names.get(c.id) ?? ""} rows={rows.filter((r) => r.connection_id === c.id)}
      start={start} end={end} slug={slug} tz={client.business_timezone} reconnect={p === "google_ads" ? googleHref : `${base}#meta-key`} hidden={hidden} />
  );

  return (
    <>
      <h1>Paid media</h1>
      <p className="sub">{client.name} · ad spend and results from the connected ad accounts. Read-only. No sample numbers are shown.</p>
      {error && <p className="banner">{ERRORS[error] ?? ERRORS.save}</p>}

      {/* ---------------- Google Ads ---------------- */}
      {gads.accounts.length === 0 && !gads.pending && (
        <section className="card">
          <header className="wh"><h3>Google Ads</h3><span className="pill pending">Not connected</span></header>
          <p className="empty">Spend, clicks and conversions by campaign, collected every night. Each ad account gets its own report.</p>
          {configured ? <a className="btn" href={googleHref}>Connect Google Ads</a>
            : <p className="empty"><b>Coming soon:</b> Flo Media is finishing the Google setup.</p>}
          <p className="fine">Sign in with a Google login that can see the ad accounts (directly, or through a manager account). FLO.OS only reads results; it never changes campaigns, bids or budgets.</p>
        </section>
      )}
      {gads.accounts.map((c) => report("google_ads", c))}
      {gads.pending && gads.pick && (
        <Picker title="Google Ads" pick={gads.pick} conn={gads.pending} slug={slug} hidden={hidden}
          retry={<a className="btn" href={googleHref}>Use a different Google login</a>} />
      )}
      {gads.accounts.length > 0 && !gads.pending && (
        <Adder provider="google_ads" adding={gads.add} first={gads.accounts[0]} base={base} slug={slug} hidden={hidden}
          other={<a className="btn" href={googleHref}>Sign in with another Google login</a>} />
      )}

      {/* ---------------- Meta ---------------- */}
      {meta.accounts.length === 0 && !meta.pending && (
        <section className="card">
          <header className="wh"><h3>Meta (Facebook and Instagram ads)</h3><span className="pill pending">Not connected</span></header>
          <p className="empty">Spend, link clicks and leads by campaign, collected every night. Each ad account gets its own report.</p>
          {staff ? <MetaKeyForm slug={slug} hidden={hidden} /> : <p className="empty">Flo Media staff connect Meta.</p>}
        </section>
      )}
      {meta.accounts.map((c) => report("meta_ads", c))}
      {meta.pending && meta.pick && (
        <Picker title="Meta" pick={meta.pick} conn={meta.pending} slug={slug} hidden={hidden}
          retry={staff ? <MetaKeyForm slug={slug} hidden={hidden} /> : null} />
      )}
      {meta.accounts.length > 0 && !meta.pending && staff && (
        <Adder provider="meta_ads" adding={meta.add} first={meta.accounts[0]} base={base} slug={slug} hidden={hidden}
          other={<MetaKeyForm slug={slug} hidden={hidden} replace />} />
      )}

      <AccountCards title="Other ad accounts" cards={others} note="Read-only: FLO.OS will read spend and results, and never change a campaign without approval." />
    </>
  );
}

type Hidden = (name: string, value: string) => React.ReactNode;
type Pick = { list?: Option[]; error?: string };

function MetaKeyForm({ slug, hidden, replace }: { slug: string; hidden: Hidden; replace?: boolean }) {
  return (
    <form action={connectMeta} className="pick" id="meta-key">
      {hidden("slug", slug)}
      <label htmlFor="meta-key-input">{replace ? "Replace the Meta key (used by every Meta account here)" : "Meta system user key"}</label>
      <input id="meta-key-input" name="key" type="password" autoComplete="off" required minLength={20} placeholder="Paste the key" />
      <button>{replace ? "Replace key" : "Connect Meta"}</button>
      <p className="fine">Made in Meta Business settings → System users → Generate token, with only the <b>ads_read</b> permission and no expiry. It's checked with Meta, then stored encrypted. FLO.OS only reads results; it never changes campaigns, budgets or audiences.</p>
    </form>
  );
}

function Picker({ title, pick, conn, slug, hidden, retry }: {
  title: string; pick: Pick; conn: ConnRow; slug: string; hidden: Hidden; retry: React.ReactNode;
}) {
  return (
    <section className="card">
      <header className="wh"><h3>{title}</h3><span className="pill pending">Almost done</span></header>
      {pick.error ? <><p className="err">{pick.error}</p>{retry}</>
        : pick.list!.length === 0 ? <><p className="empty">No other active ad accounts are available with this access.</p>{retry}</>
        : (
          <form action={chooseAdsAccount} className="pick">
            {hidden("connection", conn.id)}{hidden("slug", slug)}
            <label htmlFor={`pick-${conn.id}`}>Choose the ad account</label>
            <select id={`pick-${conn.id}`} name="account" required>
              {pick.list!.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            <button>Save</button>
          </form>
        )}
      <div className="foot row">
        <form action={disconnectAds} style={{ marginLeft: "auto" }}>{hidden("connection", conn.id)}{hidden("slug", slug)}<button className="link">Cancel</button></form>
      </div>
    </section>
  );
}

function Adder({ provider, adding, first, base, slug, hidden, other }: {
  provider: Provider; adding: Pick | null; first: ConnRow; base: string; slug: string; hidden: Hidden; other: React.ReactNode;
}) {
  const title = LABELS[provider].title;
  return (
    <section className="card">
      {!adding ? (
        <a className="btn" href={`${base}?add=${provider}`}>Add another {title} account</a>
      ) : adding.error ? (
        <><p className="err">{adding.error}</p>{other}</>
      ) : adding.list!.length === 0 ? (
        <><p className="empty">Every {title} ad account this access can see is already connected.</p>{other}</>
      ) : (
        <form action={addAdsAccount} className="pick">
          {hidden("connection", first.id)}{hidden("slug", slug)}{hidden("provider", provider)}
          <label htmlFor={`add-${provider}`}>Add a {title} ad account</label>
          <select id={`add-${provider}`} name="account" required>
            {adding.list!.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          <button>Add</button>
          <a className="link" href={base}>Cancel</a>
        </form>
      )}
    </section>
  );
}

function AccountReport({ provider, conn, name, rows, start, end, slug, tz, reconnect, hidden }: {
  provider: Provider; conn: ConnRow; name: string; rows: Row[]; start: string; end: string; slug: string; tz: string;
  reconnect: string; hidden: Hidden;
}) {
  const L = LABELS[provider];
  const currency = rows.find((r) => r.currency)?.currency ?? "USD";
  const money = (v: number) => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: v < 100 ? 2 : 0 }).format(v);
  const camps = new Map<string, Omit<Row, "connection_id" | "currency">>();
  for (const r of rows) {
    const c = camps.get(r.campaign_id) ?? { campaign_id: r.campaign_id, name: r.name, status: r.status, type: r.type, spend: 0, impressions: 0, clicks: 0, results: 0 };
    c.spend += r.spend; c.impressions += r.impressions; c.clicks += r.clicks; c.results += r.results;
    camps.set(r.campaign_id, c);
  }
  const list = [...camps.values()].sort((a, b) => b.spend - a.spend);
  const tot = list.reduce((t, c) => ({ spend: t.spend + c.spend, clicks: t.clicks + c.clicks, results: t.results + c.results }), { spend: 0, clicks: 0, results: 0 });
  const per = (s: number, r: number) => (r > 0 ? money(s / r) : "—");
  const failing = conn.status === "error" && conn.last_error;

  return (
    <section className="card">
      <header className="wh">
        <h3>{L.title} · {name || "Ad account"} <span className="fine">({shownId(provider, conn.external_account_id)})</span></h3>
        <span className={`pill ${failing ? "error" : "active"}`}>{failing ? "Needs attention" : "Connected"}</span>
      </header>
      {failing && <><p className="err">{conn.last_error}</p><a className="btn" href={reconnect}>Reconnect</a></>}
      {rows.length === 0 ? (
        <p className="empty">{conn.last_synced_at ? "No spend or results in the last 30 days." : "The first data hasn't been collected yet. It's collected every night, or click \"Refresh now\"."}</p>
      ) : (
        <>
          <p className="fine">Last 30 days ({start} to {end})</p>
          <div className="stats">
            <div><span>Spend</span><strong>{money(tot.spend)}</strong></div>
            <div><span>{L.clicks}</span><strong>{n(tot.clicks)}</strong></div>
            <div><span>{L.results}</span><strong>{one(tot.results)}</strong></div>
            <div><span>{L.per}</span><strong>{per(tot.spend, tot.results)}</strong></div>
          </div>
          <div className="scroll-x">
            <table>
              <thead><tr><th>Campaign</th><th>Type</th><th>Spend</th><th>Impressions</th><th>{L.clicks}</th><th>{L.results}</th><th>{L.per.replace("Cost per", "Cost /")}</th></tr></thead>
              <tbody>{list.map((c) => (
                <tr key={c.campaign_id}>
                  <td>{c.name || c.campaign_id}{c.status && c.status !== "ENABLED" ? <span className="fine"> · {c.status.toLowerCase()}</span> : null}</td>
                  <td>{TYPES[c.type ?? ""] ?? c.type ?? "—"}</td>
                  <td>{money(c.spend)}</td>
                  <td>{n(c.impressions)}</td>
                  <td>{n(c.clicks)}</td>
                  <td>{one(c.results)}</td>
                  <td>{per(c.spend, c.results)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <p className="fine">{L.note}</p>
        </>
      )}
      <div className="foot row">
        <form action={refreshAds}>{hidden("connection", conn.id)}{hidden("slug", slug)}<button className="link">Refresh now</button></form>
        {conn.last_synced_at && <span className="fine">Updated {whenIn(conn.last_synced_at, tz)}</span>}
        <form action={disconnectAds} style={{ marginLeft: "auto" }}>{hidden("connection", conn.id)}{hidden("slug", slug)}<button className="link">Disconnect</button></form>
      </div>
    </section>
  );
}
