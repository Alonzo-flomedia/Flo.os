import type { requireUser } from "@/lib/access";
import { tokenFor, type ConnRow } from "@/lib/connections";
import { daysAgo, listGbpLocations, type Option } from "@/lib/google";
import { allRows } from "@/lib/all-rows";
import { whenIn } from "@/lib/time";
import { addLocation, chooseLocation, disconnect, refresh } from "./actions";

// Google Business Profile on the SEO page: one report per location (read-only).

type DB = Awaited<ReturnType<typeof requireUser>>["supabase"];
type Pick = { list?: Option[]; error?: string };
type Day = { connection_id: string; day: string; search_views: number; maps_views: number; calls: number;
  website_clicks: number; directions: number; messages: number; bookings: number };
type Review = { connection_id: string; review_id: string; rating: number | null; comment: string | null;
  created_at: string | null; replied: boolean };
type Profile = { connection_id: string; title: string; average_rating: number | null; total_reviews: number | null };

const n = (v: number) => Math.round(v).toLocaleString("en-US");
const locId = (id: string) => id.split("/")[1] ?? id;

async function options(db: DB, connId: string, taken: Set<string>): Promise<Pick> {
  try {
    const list = await listGbpLocations(await tokenFor(db, connId));
    return { list: list.filter((o) => !taken.has(locId(o.id))) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't reach Google" };
  }
}

export async function BusinessProfile({ db, clientId, slug, tz, configured, adding }: {
  db: DB; clientId: string; slug: string; tz: string; configured: boolean; adding: boolean;
}) {
  const { data } = await db.from("connections")
    .select("id, provider, external_account_id, status, last_synced_at, last_error")
    .eq("client_id", clientId).eq("provider", "google_business_profile").neq("status", "disabled").order("created_at");
  const conns = (data ?? []) as unknown as ConnRow[];
  const pending = conns.find((c) => c.external_account_id === "unselected");
  const locations = conns.filter((c) => c.external_account_id !== "unselected");
  const taken = new Set(locations.map((c) => locId(c.external_account_id)));
  const [pick, add] = await Promise.all([
    pending ? options(db, pending.id, taken) : null,
    adding && locations.length > 0 && !pending ? options(db, locations[0].id, taken) : null,
  ]);

  const ids = locations.map((c) => c.id);
  const start = daysAgo(28), end = daysAgo(1);
  const [days, reviews, p] = ids.length === 0 ? [[], [], { data: [] }] : await Promise.all([
    allRows<Day>((from, to) => db.from("gbp_daily").select("*").in("connection_id", ids).gte("day", start).lte("day", end)
      .order("day").order("connection_id").range(from, to)),
    allRows<Review>((from, to) => db.from("gbp_reviews").select("connection_id, review_id, rating, comment, created_at, replied")
      .in("connection_id", ids).order("created_at", { ascending: false })
      .order("connection_id").order("review_id").range(from, to)),
    db.from("gbp_profiles").select("connection_id, title, average_rating, total_reviews").in("connection_id", ids),
  ]);
  const profiles = (p.data ?? []) as Profile[];

  const connectHref = `/api/connect/google/start?client=${encodeURIComponent(slug)}&provider=google_business_profile`;
  const base = `/c/${encodeURIComponent(slug)}/seo`;
  const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;

  return (
    <div id="business-profile">
      {locations.length === 0 && !pending && (
        <section className="card">
          <header className="wh"><h3>Google Business Profile</h3><span className="pill pending">Not connected</span></header>
          <p className="empty">How people find and contact the business on Google Search and Maps: profile views, calls, website clicks, direction requests and reviews. Each location gets its own report.</p>
          {configured ? <a className="btn" href={connectHref}>Connect Google Business Profile</a>
            : <p className="empty"><b>Coming soon:</b> Flo Media is finishing the Google setup.</p>}
          <p className="fine">Sign in with a Google login that's an owner or manager of the profile. FLO.OS only reads results; it never posts, replies to reviews or edits the profile.</p>
        </section>
      )}

      {locations.map((c) => (
        <Location key={c.id} conn={c} days={days.filter((x) => x.connection_id === c.id)}
          reviews={reviews.filter((x) => x.connection_id === c.id)} profile={profiles.find((x) => x.connection_id === c.id)}
          start={start} end={end} slug={slug} tz={tz} reconnect={connectHref} hidden={hidden} />
      ))}

      {pending && pick && (
        <section className="card">
          <header className="wh"><h3>Google Business Profile</h3><span className="pill pending">Almost done</span></header>
          {pick.error ? <><p className="err">{pick.error}</p><a className="btn" href={connectHref}>Try again</a></>
            : pick.list!.length === 0 ? <><p className="empty">This Google login doesn't manage any other Business Profile locations.</p><a className="btn" href={connectHref}>Use a different Google login</a></>
            : (
              <form action={chooseLocation} className="pick">
                {hidden("connection", pending.id)}{hidden("slug", slug)}
                <label htmlFor="gbp-pick">Choose the location</label>
                <select id="gbp-pick" name="account" required>
                  {pick.list!.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
                <button>Save</button>
              </form>
            )}
          <div className="foot row">
            <form action={disconnect} style={{ marginLeft: "auto" }}>{hidden("connection", pending.id)}{hidden("slug", slug)}<button className="link">Cancel</button></form>
          </div>
        </section>
      )}

      {locations.length > 0 && !pending && (
        <section className="card">
          {!add ? (
            <a className="btn" href={`${base}?add=gbp#business-profile`}>Add another Business Profile location</a>
          ) : add.error ? (
            <><p className="err">{add.error}</p><a className="btn" href={connectHref}>Sign in with another Google login</a></>
          ) : add.list!.length === 0 ? (
            <><p className="empty">Every location this Google login manages is already connected.</p><a className="btn" href={connectHref}>Sign in with another Google login</a></>
          ) : (
            <form action={addLocation} className="pick">
              {hidden("connection", locations[0].id)}{hidden("slug", slug)}
              <label htmlFor="gbp-add">Add a location</label>
              <select id="gbp-add" name="account" required>
                {add.list!.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <button>Add</button>
              <a className="link" href={base}>Cancel</a>
            </form>
          )}
        </section>
      )}
    </div>
  );
}

function Location({ conn, days, reviews, profile, start, end, slug, tz, reconnect, hidden }: {
  conn: ConnRow; days: Day[]; reviews: Review[]; profile?: Profile; start: string; end: string; slug: string; tz: string;
  reconnect: string; hidden: (name: string, value: string) => React.ReactNode;
}) {
  const failing = conn.status === "error" && conn.last_error;
  const sum = (k: keyof Day) => days.reduce((a, x) => a + Number(x[k] ?? 0), 0);
  const views = sum("search_views") + sum("maps_views");
  const recent = reviews.filter((x) => x.created_at && x.created_at.slice(0, 10) >= start);
  const unanswered = reviews.filter((x) => !x.replied).length;
  const date = (iso: string | null) => iso
    ? new Date(iso).toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric" }) : "";
  const stars = (v: number | null) => (v ? "★".repeat(v) + "☆".repeat(5 - v) : "No rating");
  const trend = days.map((x) => x.search_views + x.maps_views);
  const max = Math.max(...trend, 1), w = 280, h = 40;
  const path = trend.length > 1
    ? trend.map((v, i) => `${i ? "L" : "M"}${((i / (trend.length - 1)) * w).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`).join(" ") : "";

  return (
    <section className="card">
      <header className="wh">
        <h3>Google Business Profile · {profile?.title || "Location"}</h3>
        <span className={`pill ${failing ? "error" : "active"}`}>{failing ? "Needs attention" : "Connected"}</span>
      </header>
      {failing && <><p className="err">{conn.last_error}</p><a className="btn" href={reconnect}>Reconnect</a></>}
      {days.length === 0 && !profile ? (
        <p className="empty">{conn.last_synced_at ? "Google has no profile numbers for the last 28 days yet." : "The first data hasn't been collected yet. It's collected every night, or click \"Refresh now\"."}</p>
      ) : (
        <>
          <p className="fine">Last 28 days ({start} to {end})</p>
          <div className="stats">
            <div><span>Profile views</span><strong>{n(views)}</strong></div>
            <div><span>Calls</span><strong>{n(sum("calls"))}</strong></div>
            <div><span>Website clicks</span><strong>{n(sum("website_clicks"))}</strong></div>
            <div><span>Directions</span><strong>{n(sum("directions"))}</strong></div>
          </div>
          {path && (
            <svg className="trend" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Daily profile views">
              <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            </svg>
          )}
          <p className="fine">Daily profile views · Search {n(sum("search_views"))} · Maps {n(sum("maps_views"))}. Google's numbers can lag a few days.</p>

          <h4>Reviews</h4>
          {profile?.total_reviews != null ? (
            <div className="stats">
              <div><span>Rating</span><strong>{profile.average_rating != null ? Number(profile.average_rating).toFixed(1) : "—"}</strong></div>
              <div><span>Total reviews</span><strong>{n(profile.total_reviews)}</strong></div>
              <div><span>New (28 days)</span><strong>{n(recent.length)}</strong></div>
              <div><span>No reply yet</span><strong>{n(unanswered)}</strong></div>
            </div>
          ) : <p className="empty">No reviews collected yet.</p>}
          {reviews.length > 0 && (
            <table>
              <thead><tr><th>Date</th><th>Rating</th><th>Review</th><th>Reply</th></tr></thead>
              <tbody>{reviews.slice(0, 5).map((x) => (
                <tr key={x.review_id}>
                  <td>{date(x.created_at)}</td>
                  <td title={x.rating ? `${x.rating} of 5` : undefined}>{stars(x.rating)}</td>
                  <td>{x.comment ? (x.comment.length > 240 ? `${x.comment.slice(0, 240)}…` : x.comment) : <span className="fine">(rating only)</span>}</td>
                  <td>{x.replied ? "Replied" : "—"}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
          {reviews.length > 0 && <p className="fine">"No reply yet" counts the {n(reviews.length)} most recent reviews FLO.OS has saved. Replies are made in Google, not here.</p>}
        </>
      )}
      <div className="foot row">
        <form action={refresh}>{hidden("connection", conn.id)}{hidden("slug", slug)}<button className="link">Refresh now</button></form>
        {conn.last_synced_at && <span className="fine">Updated {whenIn(conn.last_synced_at, tz)}</span>}
        <form action={disconnect} style={{ marginLeft: "auto" }}>{hidden("connection", conn.id)}{hidden("slug", slug)}<button className="link">Disconnect</button></form>
      </div>
    </section>
  );
}
