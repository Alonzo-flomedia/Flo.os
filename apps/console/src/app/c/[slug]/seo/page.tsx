import { getClientContext, requireUser } from "@/lib/access";
import { googleConnections, tokenFor, type ConnRow } from "@/lib/connections";
import {
  googleConfigured, listProperties, listSites, type SeoProvider as GoogleProvider, type Option,
} from "@/lib/google";
import { loadStored, type StoredAnalytics, type StoredSearch } from "@/lib/seo-store";
import { chooseAccount, disconnect, refresh } from "./actions";
import { BusinessProfile } from "./BusinessProfile";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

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
  taken: "That Business Profile location is already connected for this client.",
};

const n = (v: number) => Math.round(v).toLocaleString("en-US");
const ago = (iso: string | null) => {
  if (!iso) return "never";
  const h = Math.round((Date.now() - new Date(iso).getTime()) / 36e5);
  return h < 1 ? "just now" : h < 48 ? `${h}h ago` : `${Math.round(h / 24)} days ago`;
};
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

type Card =
  | { kind: "connect" }
  | { kind: "pick"; conn: ConnRow; options: Option[] }
  | { kind: "data"; conn: ConnRow; search?: StoredSearch; analytics?: StoredAnalytics }
  | { kind: "waiting"; conn: ConnRow }
  | { kind: "error"; conn: ConnRow; message: string };

async function load(db: Awaited<ReturnType<typeof requireUser>>["supabase"], provider: GoogleProvider, conn?: ConnRow): Promise<Card> {
  if (!conn || conn.status === "disabled") return { kind: "connect" };
  if (conn.status === "pending" || conn.external_account_id === "unselected") {
    // Choosing the site needs a live list from Google (once, at setup).
    try {
      const token = await tokenFor(db, conn.id);
      const options = provider === "search_console" ? await listSites(token) : await listProperties(token);
      return { kind: "pick", conn, options };
    } catch (e) {
      return { kind: "error", conn, message: e instanceof Error ? e.message : "Couldn't reach Google" };
    }
  }
  // Everything else is read from the saved daily history, never live.
  const stored = await loadStored(db, provider, conn.id);
  if (conn.status === "error" && conn.last_error) {
    if (!stored) return { kind: "error", conn, message: conn.last_error };
  }
  if (!stored) return { kind: "waiting", conn };
  return provider === "search_console"
    ? { kind: "data", conn, search: stored as StoredSearch }
    : { kind: "data", conn, analytics: stored as StoredAnalytics };
}

export default async function Seo({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ error?: string; add?: string }>;
}) {
  const [{ slug }, { error, add }] = await Promise.all([params, searchParams]);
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

      <BusinessProfile db={supabase} clientId={client.id} slug={slug} tz={client.business_timezone}
        configured={configured} adding={add === "gbp"} />
    </>
  );
}

function Widget({ provider, card, slug, configured }: {
  provider: GoogleProvider; card: Card; slug: string; configured: boolean;
}) {
  const info = INFO[provider];
  const connectHref = `/api/connect/google/start?client=${encodeURIComponent(slug)}&provider=${provider}`;
  const status = card.kind === "connect" ? "Not connected"
    : card.kind === "pick" ? "Almost done" : card.kind === "error" ? "Needs attention"
    : card.kind === "waiting" ? "Collecting" : "Connected";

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

      {card.kind === "waiting" && (
        <p className="empty">Connected. The first data hasn't been saved yet. It's collected every night, or click "Refresh now".</p>
      )}
      {card.kind === "data" && card.search && <SearchData s={card.search} site={card.conn.external_account_id} />}
      {card.kind === "data" && card.analytics && <AnalyticsData a={card.analytics} />}

      {card.kind !== "connect" && (
        <div className="foot row">
          {(card.kind === "data" || card.kind === "waiting" || card.kind === "error") && card.conn.external_account_id !== "unselected" && (
            <form action={refresh}>
              <input type="hidden" name="connection" value={card.conn.id} />
              <input type="hidden" name="slug" value={slug} />
              <button className="link">Refresh now</button>
            </form>
          )}
          {card.kind === "data" && <span className="fine">Updated {ago(card.conn.last_synced_at)}</span>}
          <form action={disconnect} style={{ marginLeft: "auto" }}>
            <input type="hidden" name="connection" value={card.conn.id} />
            <input type="hidden" name="slug" value={slug} />
            <button className="link">Disconnect</button>
          </form>
        </div>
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

function Trend({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const max = Math.max(...points, 1), w = 280, h = 40;
  const d = points.map((v, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * w).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`).join(" ");
  return (
    <svg className="trend" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Daily trend">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function SearchData({ s, site }: { s: StoredSearch; site: string }) {
  return (
    <>
      <p className="fine">{site.replace(/^sc-domain:/, "")} · {s.start} to {s.end}</p>
      <Stats items={[["Clicks", n(s.clicks)], ["Impressions", n(s.impressions)], ["Click rate", pct(s.ctr)], ["Avg position", s.position ? s.position.toFixed(1) : "—"]]} />
      <Trend points={s.daily} />
      <p className="fine">Daily clicks · {s.historyDays} days of history saved</p>
      <h4>Top searches</h4>
      {s.top.length === 0 ? <p className="empty">No search data in this period yet.</p> : (
        <table><thead><tr><th>Search</th><th>Clicks</th><th>Impressions</th></tr></thead>
          <tbody>{s.top.slice(0, 5).map((r) => <tr key={r.key}><td>{r.key}</td><td>{n(r.clicks ?? 0)}</td><td>{n(r.impressions ?? 0)}</td></tr>)}</tbody>
        </table>
      )}
    </>
  );
}

function AnalyticsData({ a }: { a: StoredAnalytics }) {
  return (
    <>
      <p className="fine">{a.start} to {a.end}</p>
      <Stats items={[["Sessions", n(a.sessions)], ["Avg daily users", n(a.avgDailyUsers)], ["Key events", n(a.keyEvents)]]} />
      <Trend points={a.daily} />
      <p className="fine">Daily sessions · {a.historyDays} days of history saved</p>
      <h4>Top pages</h4>
      {a.top.length === 0 ? <p className="empty">No visits in this period yet.</p> : (
        <table><thead><tr><th>Page</th><th>Sessions</th></tr></thead>
          <tbody>{a.top.slice(0, 5).map((r) => <tr key={r.key}><td>{r.key}</td><td>{n(r.sessions ?? 0)}</td></tr>)}</tbody>
        </table>
      )}
    </>
  );
}
