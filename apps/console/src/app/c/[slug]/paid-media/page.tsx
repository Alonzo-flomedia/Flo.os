import { getClientContext, requireUser } from "@/lib/access";
import { AccountCards, PAID_MEDIA } from "@/components/AccountCards";
import { googleConnections, tokenFor, type ConnRow } from "@/lib/connections";
import { googleConfigured, listAdsAccounts, daysAgo, type Option } from "@/lib/google";
import { whenIn } from "@/lib/time";
import { chooseAdsAccount, disconnectAds, refreshAds } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const ERRORS: Record<string, string> = {
  denied: "Google sign-in was cancelled. Nothing was connected.",
  not_configured: "Google connections aren't switched on yet. Flo Media needs to finish the Google setup.",
  no_refresh: "Google didn't grant ongoing access. Please try connecting again.",
  scope: "Google Ads access wasn't granted, so nothing was connected. Please allow access when asked.",
  state: "That sign-in link expired. Please try connecting again.",
  google: "Google sign-in didn't complete. Please try again.",
  save: "Couldn't save the connection. Please try again.",
  provider: "Unknown connection type.",
};

type Row = { day: string; campaign_id: string; campaign_name: string; campaign_status: string | null; channel: string | null;
  currency: string | null; cost: number; impressions: number; clicks: number; conversions: number };
type Camp = { id: string; name: string; status: string | null; channel: string | null; cost: number; impressions: number; clicks: number; conversions: number };

const CHANNEL: Record<string, string> = {
  SEARCH: "Search", PERFORMANCE_MAX: "Performance Max", DISPLAY: "Display", VIDEO: "Video",
  LOCAL_SERVICES: "Local Services", SHOPPING: "Shopping", DEMAND_GEN: "Demand Gen", LOCAL: "Local", SMART: "Smart",
};
const n = (v: number) => Math.round(v).toLocaleString("en-US");

type Card =
  | { kind: "connect" }
  | { kind: "pick"; conn: ConnRow; options: Option[] }
  | { kind: "error"; conn: ConnRow; message: string }
  | { kind: "ok"; conn: ConnRow };

export default async function PaidMedia({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ error?: string }>;
}) {
  const [{ slug }, { error }] = await Promise.all([params, searchParams]);
  const { client } = await getClientContext(slug);
  const { supabase } = await requireUser();
  const configured = googleConfigured();
  const conn = (await googleConnections(supabase, client.id, ["google_ads"])).get("google_ads");

  let card: Card = { kind: "connect" };
  if (conn && conn.status !== "disabled") {
    if (conn.status === "pending" || conn.external_account_id === "unselected") {
      try {
        card = { kind: "pick", conn, options: await listAdsAccounts(await tokenFor(supabase, conn.id)) };
      } catch (e) {
        card = { kind: "error", conn, message: e instanceof Error ? e.message : "Couldn't reach Google Ads" };
      }
    } else {
      card = conn.status === "error" && conn.last_error ? { kind: "error", conn, message: conn.last_error } : { kind: "ok", conn };
    }
  }

  // Last 30 complete days, from the stored daily history (never live).
  const start = daysAgo(30), end = daysAgo(1);
  let rows: Row[] = [];
  if (conn && card.kind !== "connect" && card.kind !== "pick") {
    const { data } = await supabase.from("google_ads_daily")
      .select("day, campaign_id, campaign_name, campaign_status, channel, currency, cost, impressions, clicks, conversions")
      .eq("connection_id", conn.id).gte("day", start).lte("day", end).limit(20000);
    rows = ((data ?? []) as Row[]).map((r) => ({ ...r, cost: Number(r.cost), impressions: Number(r.impressions), clicks: Number(r.clicks), conversions: Number(r.conversions) }));
  }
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

  const connectHref = `/api/connect/google/start?client=${encodeURIComponent(slug)}&provider=google_ads`;
  const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;
  const others = PAID_MEDIA.filter((c) => c.name !== "Google Ads");

  return (
    <>
      <h1>Paid media</h1>
      <p className="sub">{client.name} · ad spend and results from the connected ad accounts. Read-only. No sample numbers are shown.</p>
      {error && <p className="banner">{ERRORS[error] ?? ERRORS.google}</p>}

      <section className="card">
        <header className="wh">
          <h3>Google Ads</h3>
          <span className={`pill ${card.kind === "ok" ? "active" : card.kind === "error" ? "error" : "pending"}`}>
            {card.kind === "connect" ? "Not connected" : card.kind === "pick" ? "Almost done" : card.kind === "error" ? "Needs attention" : "Connected"}
          </span>
        </header>

        {card.kind === "connect" && (
          <>
            <p className="empty">Spend, clicks and conversions by campaign, collected every night.</p>
            {configured ? <a className="btn" href={connectHref}>Connect Google Ads</a>
              : <p className="empty"><b>Coming soon:</b> Flo Media is finishing the Google setup.</p>}
            <p className="fine">Sign in with a Google login that can see the ad account (the account itself, or a manager account it's linked to). FLO.OS only reads results; it never changes campaigns, bids or budgets.</p>
          </>
        )}

        {card.kind === "pick" && (card.options.length === 0 ? (
          <>
            <p className="empty">This Google login can't see any active Google Ads accounts. Try a different Google login.</p>
            <a className="btn" href={connectHref}>Use a different login</a>
          </>
        ) : (
          <form action={chooseAdsAccount} className="pick">
            {hidden("connection", card.conn.id)}{hidden("slug", slug)}
            <label htmlFor="ads-acct">Choose the ad account</label>
            <select id="ads-acct" name="account" required>
              {card.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            <button>Save</button>
          </form>
        ))}

        {card.kind === "error" && (
          <>
            <p className="err">{card.message}</p>
            <a className="btn" href={connectHref}>Reconnect</a>
          </>
        )}

        {(card.kind === "ok" || card.kind === "error") && (
          rows.length === 0 ? (
            <p className="empty">{card.conn.last_synced_at ? "No spend or results in the last 30 days." : "Connected. The first data hasn't been collected yet. It's collected every night, or click \"Refresh now\"."}</p>
          ) : (
            <>
              <p className="fine">Last 30 days ({start} to {end}) · account {card.conn.external_account_id.split(":")[0].replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3")}</p>
              <div className="stats">
                <div><span>Spend</span><strong>{money(tot.cost)}</strong></div>
                <div><span>Clicks</span><strong>{n(tot.clicks)}</strong></div>
                <div><span>Conversions</span><strong>{tot.conversions.toLocaleString("en-US", { maximumFractionDigits: 1 })}</strong></div>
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
                      <td>{c.conversions.toLocaleString("en-US", { maximumFractionDigits: 1 })}</td>
                      <td>{perConv(c.cost, c.conversions)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <p className="fine">Conversions are as Google Ads counts them (the account's conversion actions), not leads in the lead ledger.</p>
            </>
          )
        )}

        {card.kind !== "connect" && (
          <div className="foot row">
            {card.kind !== "pick" && (
              <form action={refreshAds}>{hidden("connection", card.conn.id)}{hidden("slug", slug)}<button className="link">Refresh now</button></form>
            )}
            {card.conn.last_synced_at && <span className="fine">Updated {whenIn(card.conn.last_synced_at, client.business_timezone)}</span>}
            <form action={disconnectAds} style={{ marginLeft: "auto" }}>{hidden("connection", card.conn.id)}{hidden("slug", slug)}<button className="link">Disconnect</button></form>
          </div>
        )}
      </section>

      <AccountCards title="Other ad accounts" cards={others} note="Read-only: FLO.OS will read spend and results, and never change a campaign without approval." />
    </>
  );
}
