import { getClientContext, requireUser } from "@/lib/access";
import { googleConnections, tokenFor, type ConnRow } from "@/lib/connections";
import {
  analyticsSummary, googleConfigured, listProperties, listSites, searchSummary,
  type AnalyticsSummary, type GoogleProvider, type Option, type SearchSummary,
} from "@/lib/google";
import { chooseAccount, disconnect } from "./actions";

export const dynamic = "force-dynamic";

const INFO: Record<GoogleProvider, { title: string; what: string; pick: string }> = {
  search_console: {
    title: "Google Search Console",
    what: "How the site shows up in Google search: clicks, impressions, position and top searches.",
    pick: "Choose the website",
  },
  ga4: {
    title: "Google Analytics",
    what: "What visitors do on the site: sessions, users, key events and top pages.",
    pick: "Choose the Analytics property",
  },
};

const ERRORS: Record<string, string> = {
  denied: "Google sign-in was cancelled. Nothing was connected.",
  not_configured: "Google connections aren't switched on yet. Flo Media needs to finish the Google setup.",
  no_refresh: "Google didn't grant ongoing access. Please try connecting again.",
  scope: "Read-only access wasn't granted, so nothing was connected. Please allow access when asked.",
  state: "That sign-in link expired. Please try connecting again.",
  google: "Google sign-in didn't complete. Please try again.",
  save: "Couldn't save the connection. Please try again.",
  provider: "Unknown connection type.",
};

const n = (v: number) => Math.round(v).toLocaleString("en-US");
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

type Card =
  | { kind: "connect" }
  | { kind: "pick"; conn: ConnRow; options: Option[] }
  | { kind: "data"; conn: ConnRow; search?: SearchSummary; analytics?: AnalyticsSummary }
  | { kind: "error"; conn: ConnRow; message: string };

async function load(db: Awaited<ReturnType<typeof requireUser>>["supabase"], provider: GoogleProvider, conn?: ConnRow): Promise<Card> {
  if (!conn || conn.status === "disabled") return { kind: "connect" };
  try {
    const token = await tokenFor(db, conn.id);
    if (conn.status === "pending" || conn.external_account_id === "unselected") {
      const options = provider === "search_console" ? await listSites(token) : await listProperties(token);
      return { kind: "pick", conn, options };
    }
    const card: Card = provider === "search_console"
      ? { kind: "data", conn, search: await searchSummary(token, conn.external_account_id) }
      : { kind: "data", conn, analytics: await analyticsSummary(token, conn.external_account_id) };
    await db.rpc("mark_connection_checked", { p_connection: conn.id, p_error: null });
    return card;
  } catch (e) {
    const message = e instanceof Error ? e.message : "Couldn't reach Google";
    await db.rpc("mark_connection_checked", { p_connection: conn.id, p_error: message });
    return { kind: "error", conn, message };
  }
}

export default async function Seo({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const [{ slug }, { error }] = await Promise.all([params, searchParams]);
  const { client } = await getClientContext(slug);
  const { supabase } = await requireUser();
  const configured = googleConfigured();
  const conns = await googleConnections(supabase, client.id);
  const providers: GoogleProvider[] = ["search_console", "ga4"];
  const cards = await Promise.all(providers.map((p) => load(supabase, p, conns.get(p))));

  return (
    <>
      <h1>SEO / website</h1>
      <p className="sub">{client.name} · connect Google to see real search and website numbers. Access is read-only.</p>
      {error && <p className="banner">{ERRORS[error] ?? ERRORS.google}</p>}

      <div className="widgets">
        {providers.map((p, i) => (
          <Widget key={p} provider={p} card={cards[i]} slug={slug} configured={configured} />
        ))}
      </div>
    </>
  );
}

function Widget({ provider, card, slug, configured }: {
  provider: GoogleProvider; card: Card; slug: string; configured: boolean;
}) {
  const info = INFO[provider];
  const connectHref = `/api/connect/google/start?client=${encodeURIComponent(slug)}&provider=${provider}`;
  const status = card.kind === "connect" ? "Not connected"
    : card.kind === "pick" ? "Almost done" : card.kind === "error" ? "Needs attention" : "Connected";

  return (
    <section className="card widget">
      <header className="wh">
        <h3>{info.title}</h3>
        <span className={`pill ${card.kind === "data" ? "active" : card.kind === "error" ? "error" : "pending"}`}>{status}</span>
      </header>

      {card.kind === "connect" && (
        <>
          <p className="empty">{info.what}</p>
          {configured
            ? <a className="btn" href={connectHref}>Connect {info.title}</a>
            : <p className="empty"><b>Coming soon:</b> Flo Media is finishing the Google setup.</p>}
          <p className="fine">You'll sign in with Google and approve read-only access. You can disconnect any time.</p>
        </>
      )}

      {card.kind === "pick" && (
        card.options.length === 0
          ? <>
              <p className="empty">This Google account doesn't have access to any {provider === "search_console" ? "Search Console sites" : "Analytics properties"}. Try connecting with a different Google account.</p>
              <a className="btn" href={connectHref}>Use a different account</a>
            </>
          : <form action={chooseAccount} className="pick">
              <input type="hidden" name="connection" value={card.conn.id} />
              <input type="hidden" name="slug" value={slug} />
              <label htmlFor={`acct-${provider}`}>{info.pick}</label>
              <select id={`acct-${provider}`} name="account" required>
                {card.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <button>Save</button>
            </form>
      )}

      {card.kind === "error" && (
        <>
          <p className="err">{card.message}</p>
          <a className="btn" href={connectHref}>Reconnect</a>
        </>
      )}

      {card.kind === "data" && card.search && <SearchData s={card.search} site={card.conn.external_account_id} />}
      {card.kind === "data" && card.analytics && <AnalyticsData a={card.analytics} />}

      {card.kind !== "connect" && (
        <form action={disconnect} className="foot">
          <input type="hidden" name="connection" value={card.conn.id} />
          <input type="hidden" name="slug" value={slug} />
          <button className="link">Disconnect</button>
        </form>
      )}
    </section>
  );
}

function Stats({ items }: { items: [string, string][] }) {
  return (
    <div className="stats">
      {items.map(([k, v]) => <div key={k}><span>{k}</span><strong>{v}</strong></div>)}
    </div>
  );
}

function SearchData({ s, site }: { s: SearchSummary; site: string }) {
  return (
    <>
      <p className="fine">{site.replace(/^sc-domain:/, "")} · {s.start} to {s.end}</p>
      <Stats items={[["Clicks", n(s.clicks)], ["Impressions", n(s.impressions)], ["Click rate", pct(s.ctr)], ["Avg position", s.position ? s.position.toFixed(1) : "—"]]} />
      <h4>Top searches</h4>
      {s.top.length === 0 ? <p className="empty">No search data in this period yet.</p> : (
        <table><thead><tr><th>Search</th><th>Clicks</th><th>Impressions</th></tr></thead>
          <tbody>{s.top.map((r) => <tr key={r.key}><td>{r.key}</td><td>{n(r.clicks)}</td><td>{n(r.impressions)}</td></tr>)}</tbody>
        </table>
      )}
    </>
  );
}

function AnalyticsData({ a }: { a: AnalyticsSummary }) {
  return (
    <>
      <p className="fine">Last 28 days</p>
      <Stats items={[["Sessions", n(a.sessions)], ["Users", n(a.users)], ["Key events", n(a.keyEvents)]]} />
      <h4>Top pages</h4>
      {a.top.length === 0 ? <p className="empty">No visits in this period yet.</p> : (
        <table><thead><tr><th>Page</th><th>Sessions</th></tr></thead>
          <tbody>{a.top.map((r) => <tr key={r.key}><td>{r.key}</td><td>{n(r.sessions)}</td></tr>)}</tbody>
        </table>
      )}
    </>
  );
}
