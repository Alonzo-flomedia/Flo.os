import Link from "next/link";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { DecideForm } from "@/components/DecideForm";
import { callText, seoWorkText, stageOf, type Call, type CardState } from "@/lib/cards";
import { allClearText, PROBLEM_PAGE, problemText, trendText, type ClientAlerts } from "@/lib/health";
import { dayIn, whenIn } from "@/lib/time";
import { addNote, setNoteDone } from "./notes/actions";

const money = (n: number | null) =>
  n == null ? "Not set" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

const NOTE_MSG: Record<string, string> = {
  added: "Note added.", done: "Marked done.", reopened: "Note reopened.",
  empty: "Give the note a title.", denied: "Only Flo Media staff can change notes.", failed: "That didn't work. Try again.",
};

type AlertCard = { id: string; call: Call | null; call_why: string | null; review_on: string | null };
type Cards = Partial<Record<"leads" | "clicks", AlertCard>>;
type Note = { id: number; title: string; details: string; status: string; created_at: string; done_at: string | null };

export default async function Overview({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ note?: string }>;
}) {
  const [{ slug }, { note }] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  const staff = canOperate(role);
  const tz = client.business_timezone;

  let notes: Note[] = [];
  let alerts: ClientAlerts | null = null;
  let connected = 0;
  let cards: Cards | null = null;   // null: not an admin, or couldn't be read
  let waiting = { decide: 0, check: 0 };
  const today = dayIn();
  if (staff) {
    const { supabase } = await requireUser();
    const [{ data }, { data: a }, { count }] = await Promise.all([supabase.from("client_notes").select("id, title, details, status, created_at, done_at")
      .eq("client_id", client.id).order("created_at", { ascending: false }).limit(100),
      supabase.rpc("client_alerts", { p_client: client.id }),
      // The same accounts the database checks look at (app.connection_problems).
      supabase.from("connections").select("id", { count: "exact", head: true }).eq("client_id", client.id)
        .in("status", ["active", "error"]).neq("external_account_id", "unselected").in("provider", Object.keys(PROBLEM_PAGE))]);
    // A failed count means we can't say whether anything is connected, so it isn't an all-clear.
    alerts = count === null ? null : (a as ClientAlerts | null) ?? null;
    connected = count ?? 0;
    notes = (data ?? []) as Note[];
    if (role === "flo_admin") {
      const [c, open] = await Promise.all([
        supabase.rpc("alert_cards", { p_client: client.id }),
        supabase.from("flo_memory").select("id, needs_call, call, verdict, review_on").eq("client_id", client.id)
          .eq("verdict", "pending").or("needs_call.eq.true,call.in.(act,watch),review_on.not.is.null").limit(500),
      ]);
      cards = c.error ? null : (c.data as Cards);
      // Cards with their buttons already on this page aren't counted twice.
      const here = new Set(Object.values(cards ?? {}).map((x) => x.id));
      for (const o of (open.data ?? []) as (CardState & { id: string })[]) {
        const s = stageOf(o, today);
        if (s === "check" || (s === "decide" && !here.has(o.id))) waiting[s]++;
      }
    }
  }
  const open = notes.filter((n) => n.status === "open");
  const done = notes.filter((n) => n.status === "done").slice(0, 10);
  const hidden = (name: string, value: string | number) => <input type="hidden" name={name} value={value} />;

  return (
    <>
      <h1>{client.name}</h1>
      <p className="sub">Overview</p>

      {staff && <Attention alerts={alerts} connected={connected} slug={slug} tz={tz} client={client.id} cards={cards} waiting={waiting} today={today} />}

      {staff && (
        <section className="card" id="notes">
          <h3>Notes{open.length ? ` (${open.length} open)` : ""}</h3>
          <p className="fine">Flo Media staff only. Parked work, open questions and things to check later.</p>
          {note && NOTE_MSG[note] && <p className="banner">{NOTE_MSG[note]}</p>}
          {open.length === 0 ? <p className="empty">No open notes.</p> : open.map((n) => (
            <div key={n.id} style={{ borderTop: "1px solid #eee", padding: "10px 0" }}>
              <div className="wh">
                <b>{n.title}</b>
                <form action={setNoteDone}>{hidden("slug", slug)}{hidden("id", n.id)}{hidden("done", "1")}<button className="link">Mark done</button></form>
              </div>
              {n.details && <p style={{ whiteSpace: "pre-wrap", margin: "4px 0" }}>{n.details}</p>}
              <div className="fine">Added {whenIn(n.created_at, tz)}</div>
            </div>
          ))}
          <details style={{ marginTop: 8 }}>
            <summary className="fine">Add a note</summary>
            <form action={addNote} className="grid-form" style={{ marginTop: 8 }}>
              {hidden("slug", slug)}
              <input name="title" placeholder="Title" maxLength={200} required />
              <textarea name="details" placeholder="Details (optional)" maxLength={4000} rows={4} />
              <button>Add note</button>
            </form>
          </details>
          {done.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary className="fine">Done ({done.length})</summary>
              {done.map((n) => (
                <div key={n.id} className="wh" style={{ padding: "4px 0" }}>
                  <span className="fine">{n.title} · done {n.done_at ? whenIn(n.done_at, tz) : ""}</span>
                  <form action={setNoteDone}>{hidden("slug", slug)}{hidden("id", n.id)}{hidden("done", "0")}<button className="link">Reopen</button></form>
                </div>
              ))}
            </details>
          )}
        </section>
      )}

      <section className="card">
        <h3>Client profile</h3>
        <dl className="facts">
          <dt>Business timezone</dt><dd>{client.business_timezone}</dd>
          <dt>Trades</dt><dd>{client.trades.length ? client.trades.join(", ") : "Not set"}</dd>
          <dt>Service ZIPs</dt><dd>{client.service_zips.length ? client.service_zips.join(", ") : "Not set"}</dd>
          <dt>Monthly budget cap</dt><dd>{money(client.monthly_budget_cap)}</dd>
        </dl>
      </section>
    </>
  );
}

/** What's wrong or unusual right now. Worked out live, so it clears itself once it's fixed. */
function Attention({ alerts, connected, slug, tz, client, cards, waiting, today }: {
  alerts: ClientAlerts | null; connected: number; slug: string; tz: string;
  client: string; cards: Cards | null; waiting: { decide: number; check: number }; today: string;
}) {
  const items: { text: string; href: string; link: string; bad?: boolean; alert?: "leads" | "clicks" }[] = [];
  if (alerts) {
    for (const p of alerts.problems) items.push({ text: problemText(p, tz), href: `/c/${slug}/${PROBLEM_PAGE[p.provider] ?? "integrations"}`, link: "Check the connection", bad: true });
    if (alerts.leads?.notable) items.push({ text: trendText("Leads", alerts.leads), href: `/c/${slug}/analytics?tab=weekly`, link: "Open the weekly view", alert: "leads" });
    if (alerts.clicks?.notable) items.push({ text: trendText("Google search clicks", alerts.clicks), href: `/c/${slug}/seo`, link: "Open SEO", alert: "clicks" });
    if (alerts.seo_work?.idle) items.push({ text: seoWorkText(alerts.seo_work), href: `/c/${slug}/website`, link: "Open Website" });
  }
  return (
    <section className="card">
      <h3>Needs attention{items.length ? ` (${items.length})` : ""}</h3>
      {!alerts ? <p className="empty">These checks couldn't run just now, so this isn't an all-clear. Try reloading the page.</p>
        : items.length === 0 ? <p className="empty">{allClearText(connected, alerts)}{connected === 0 && <> <Link href={`/c/${slug}/integrations`}>Connect one →</Link></>}</p>
        : items.map((i) => {
          const card = i.alert && cards?.[i.alert];
          return (
            <div key={i.text} style={{ margin: "8px 0" }}>
              <span className={i.bad ? "err" : card && card.call === "ignore" ? "fine" : "warn-text"}>{i.text}</span> <Link href={i.href} className="fine">{i.link} →</Link>
              {i.alert && cards && (card?.call
                ? <div className="fine">{callText({ call: card.call, review_on: card.review_on })}{card.call_why ? ` "${card.call_why}"` : ""} <Link href={`/memory?client=${client}`}>Open the card →</Link></div>
                : <DecideForm target={{ client, alert: i.alert }} today={today} />)}
            </div>
          );
        })}
      {(waiting.decide > 0 || waiting.check > 0) && (
        <p className="fine">
          {[waiting.decide > 0 && `${waiting.decide} ${waiting.decide === 1 ? "card needs" : "cards need"} your call`,
            waiting.check > 0 && `${waiting.check} ${waiting.check === 1 ? "result is" : "results are"} ready to check`].filter(Boolean).join(" and ")}.{" "}
          <Link href={`/memory?client=${client}`}>Open Decisions →</Link>
        </p>
      )}
      {alerts && !alerts.leads && !alerts.leads_stale && <p className="fine">Leads aren't compared yet: that takes 5 weeks of lead history.</p>}
      {alerts?.leads_stale && <p className="fine">Lead trends are paused until JobTread syncs again, so old data can't look like a drop in leads.</p>}
    </section>
  );
}
