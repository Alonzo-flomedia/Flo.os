import { getClientContext, requireUser } from "@/lib/access";
import { AccountCards, PAID_MEDIA } from "@/components/AccountCards";
import { tokenFor, type ConnRow } from "@/lib/connections";
import { googleConfigured, listAdsAccounts, daysAgo, type Option } from "@/lib/google";
import { whenIn } from "@/lib/time";
import { addAdsAccount, chooseAdsAccount, disconnectAds, refreshAds } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const ERRORS: Record<string, string> = {
  denied: "Google sign-in was cancelled. Nothing was connected.",
  not_configured: "Google connections aren't switched on yet. Flo Media needs to finish the Google setup.",
  no_refresh: "Google didn't grant ongoing access. Please try connecting again.",
  scope: "Google Ads access wasn't granted, so nothing was connected. Please allow access when asked.",
  state: "That sign-in link expired. Please try connecting again.",
  google: "Google sign-in didn't complete. Please try again.",
  save: "Couldn't save that. Please try again.",
  taken: "That ad account is already connected for this client.",
  provider: "Unknown connection type.",
};

type Row = { connection_id: string; campaign_id: string; campaign_name: string; campaign_status: string | null; channel: string | null;
  currency: string | null; cost: number; impressions: number; clicks: number; conversions: number };
type Camp = { id: string; name: string; status: string | null; channel: string | null; cost: number; impressions: number; clicks: number; conversions: number };

const CHANNEL: Record<string, string> = {
  SEARCH: "Search", PERFORMANCE_MAX: "Performance Max", DISPLAY: "Display", VIDEO: "Video",
  LOCAL_SERVICES: "Local Services", SHOPPING: "Shopping", DEMAND_GEN: "Demand Gen", LOCAL: "Local", SMART: "Smart",
};
const n = (v: number) => Math.round(v).toLocaleString("en-US");
const dashed = (id: string) => id.split(":")[0].replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3");
const customer = (id: string) => id.split(":")[0];

async function options(db: Awaited<ReturnType<typeof requireUser>>["supabase"], connId: string, taken: Set<string>) {
  try {
    const all = await listAdsAccounts(await tokenFor(db, connId));
    return { list: all.filter((o: Option) => !taken.has(customer(o.id))) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't reach Google Ads" };
  }
}

export default async function PaidMedia({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ error?: string; add?: string }>;
}) {
  const [{ slug }, { error, add }] = await Promise.all([params, searchParams]);
  const { client } = await getClientContext(slug);
  const { supabase } = await requireUser();
  const configured = googleConfigured();

  const { data: connData } = await supabase.from("connections")
    .select("id, provider, external_account_id, status, last_synced_at, last_error")
    .eq("client_id", client.id).eq("provider", "google_ads").neq("status", "disabled").order("created_at");
  const conns = (connData ?? []) as ConnRow[];
  const pending = conns.find((c) => c.external_account_id === "unselected");
  const accounts = conns.filter((c) => c.external_account_id !== "unselected");
  const taken = new Set(accounts.map((c) => customer(c.external_account_id)));

  const pick = pending ? await options(supabase, pending.id, taken) : null;
  const adding = add && accounts.length > 0 && !pending ? await options(supabase, accounts[0].id, taken) : null;

  // Last 30 complete days, from the stored daily history (never live).
  const start = daysAgo(30), end = daysAgo(1);
  const ids = accounts.map((c) => c.id);
  const [{ data: rowData }, { data: names }] = ids.length
    ? await Promise.all([
        supabase.from("google_ads_daily")
          .select("connection_id, campaign_id, campaign_name, campaign_status, channel, currency, cost, impressions, clicks, conversions")
          .in("connection_id", ids).gte("day", start).lte("day", end).limit(50000),
        supabase.from("google_top_lists").select("connection_id, items").in("connection_id", ids),
      ])
    : [{ data: [] }, { data: [] }];
  const rows = ((rowData ?? []) as Row[]).map((r) => ({ ...r, cost: Number(r.cost), impressions: Number(r.impressions), clicks: Number(r.clicks), conversions: Number(r.conversions) }));
  const nameOf = new Map(((names ?? []) as { connection_id: string; items: { key?: string }[] }[])
    .map((x) => [x.connection_id, x.items?.[0]?.key ?? ""]));

  const connectHref = `/api/connect/google/start?client=${encodeURIComponent(slug)}&provider=google_ads`;
  const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;
  const others = PAID_MEDIA.filter((c) => c.name !== "Google Ads");

  return (
    <>
      <h1>Paid media</h1>
      <p className="sub">{client.name} · ad spend and results from the connected ad accounts. Read-only. No sample numbers are shown.</p>
      {error && <p className="banner">{ERRORS[error] ?? ERRORS.google}</p>}

      {accounts.length === 0 && !pending && (
        <section className="card">
          <header className="wh"><h3>Google Ads</h3><span className="pill pending">Not connected</span></header>
          <p className="empty">Spend, clicks and conversions by campaign, collected every night. Each ad account gets its own report.</p>
          {configured ? <a className="btn" href={connectHref}>Connect Google Ads</a>
            : <p className="empty"><b>Coming soon:</b> Flo Media is finishing the Google setup.</p>}
          <p className="fine">Sign in with a Google login that can see the ad accounts (directly, or through a manager account). FLO.OS only reads results; it never changes campaigns, bids or budgets.</p>
        </section>
      )}

      {accounts.map((c) => (
        <AccountReport key={c.id} conn={c} name={nameOf.get(c.id) ?? ""} rows={rows.filter((r) => r.connection_id === c.id)}
          start={start} end={end} slug={slug} tz={client.business_timezone} connectHref={connectHref} hidden={hidden} />
      ))}

      {pending && pick && (
        <section className="card">
          <header className="wh"><h3>Google Ads</h3><span className="pill pending">Almost done</span></header>
          {"error" in pick ? (
            <><p className="err">{pick.error}</p><a className="btn" href={connectHref}>Reconnect</a></>
          ) : pick.list!.length === 0 ? (
            <><p className="empty">This Google login can't see any other active Google Ads accounts. Try a different Google login.</p>
              <a className="btn" href={connectHref}>Use a different login</a></>
          ) : (
            <form action={chooseAdsAccount} className="pick">
              {hidden("connection", pending.id)}{hidden("slug", slug)}
              <label htmlFor="ads-acct">Choose the ad account</label>
              <select id="ads-acct" name="account" required>
                {pick.list!.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <button>Save</button>
            </form>
          )}
          <div className="foot row">
            <form action={disconnectAds} style={{ marginLeft: "auto" }}>{hidden("connection", pending.id)}{hidden("slug", slug)}<button className="link">Cancel</button></form>
          </div>
        </section>
      )}

      {accounts.length > 0 && !pending && (
        <section className="card">
          {!adding ? (
            <a className="btn" href={`/c/${encodeURIComponent(slug)}/paid-media?add=1`}>Add another Google Ads account</a>
          ) : "error" in adding ? (
            <><p className="err">{adding.error}</p><a className="btn" href={connectHref}>Sign in to Google again</a></>
          ) : adding.list!.length === 0 ? (
            <><p className="empty">Every ad account this Google login can see is already connected. To add one from a different login, sign in with it.</p>
              <a className="btn" href={connectHref}>Sign in with another Google login</a></>
          ) : (
            <form action={addAdsAccount} className="pick">
              {hidden("connection", accounts[0].id)}{hidden("slug", slug)}
              <label htmlFor="ads-add">Add an ad account</label>
              <select id="ads-add" name="account" required>
                {adding.list!.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <button>Add</button>
              <a className="link" href={`/c/${encodeURIComponent(slug)}/paid-media`}>Cancel</a>
            </form>
          )}
        </section>
      )}

      <AccountCards title="Other ad accounts" cards={others} note="Read-only: FLO.OS will read spend and results, and never change a campaign without approval." />
    </>
  );
}

function AccountReport({ conn, name, rows, start, end, slug, tz, connectHref, hidden }: {
  conn: ConnRow; name: string; rows: Row[]; start: string; end: string; slug: string; tz: string; connectHref: string;
  hidden: (name: string, value: string) => React.ReactNode;
}) {
  const currency = rows.find((r) => r.currency)?.currency ?? "USD";
  const money = (v: number) => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: v < 100 ? 2 : 0 }).format(v);
  const camps = new Map<string, Camp>();
  for (const r of rows) {
    const c = camps.get(r.campaign_id) ?? { id: r.campaign_id, name: r.campaign_name, status: r.campaign_status, channel: r.channel, cost: 0, impressions: 0, clicks: 0, conversions: 0 };
    c.cost += r.cost; c.impressions += r.impressions; c.clicks += r.clicks; c.conversions += r.conversions;
    camps.set(r.campaign_id, c);
  }
  const list = [...camps.values()].sort((a, b) => b.cost - a.cost);
  const tot = list.reduce((t, c) => ({ cost: t.cost + c.cost, clicks: t.clicks + c.clicks, impressions: t.impressions + c.impressions, conversions: t.conversions + c.conversions }),
    { cost: 0, clicks: 0, impressions: 0, conversions: 0 });
  const perConv = (cost: number, conv: number) => (conv > 0 ? money(cost / conv) : "—");
  const failing = conn.status === "error" && conn.last_error;
  const conv = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 1 });

  return (
    <section className="card">
      <header className="wh">
        <h3>Google Ads · {name || "Ad account"} <span className="fine">({dashed(conn.external_account_id)})</span></h3>
        <span className={`pill ${failing ? "error" : "active"}`}>{failing ? "Needs attention" : "Connected"}</span>
      </header>
      {failing && <><p className="err">{conn.last_error}</p><a className="btn" href={connectHref}>Reconnect</a></>}
      {rows.length === 0 ? (
        <p className="empty">{conn.last_synced_at ? "No spend or results in the last 30 days." : "The first data hasn't been collected yet. It's collected every night, or click \"Refresh now\"."}</p>
      ) : (
        <>
          <p className="fine">Last 30 days ({start} to {end})</p>
          <div className="stats">
            <div><span>Spend</span><strong>{money(tot.cost)}</strong></div>
            <div><span>Clicks</span><strong>{n(tot.clicks)}</strong></div>
            <div><span>Conversions</span><strong>{conv(tot.conversions)}</strong></div>
            <div><span>Cost per conversion</span><strong>{perConv(tot.cost, tot.conversions)}</strong></div>
          </div>
          <div className="scroll-x">
            <table>
              <thead><tr><th>Campaign</th><th>Type</th><th>Spend</th><th>Impressions</th><th>Clicks</th><th>Conversions</th><th>Cost / conv.</th></tr></thead>
              <tbody>{list.map((c) => (
                <tr key={c.id}>
                  <td>{c.name || c.id}{c.status && c.status !== "ENABLED" ? <span className="fine"> · {c.status.toLowerCase()}</span> : null}</td>
                  <td>{CHANNEL[c.channel ?? ""] ?? c.channel ?? "—"}</td>
                  <td>{money(c.cost)}</td>
                  <td>{n(c.impressions)}</td>
                  <td>{n(c.clicks)}</td>
                  <td>{conv(c.conversions)}</td>
                  <td>{perConv(c.cost, c.conversions)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <p className="fine">Conversions are as Google Ads counts them (the account's conversion actions), not leads in the lead ledger.</p>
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
