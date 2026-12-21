import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { whenIn } from "@/lib/time";
import { addNote, setNoteDone } from "./notes/actions";

const money = (n: number | null) =>
  n == null ? "Not set" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

const NOTE_MSG: Record<string, string> = {
  added: "Note added.", done: "Marked done.", reopened: "Note reopened.",
  empty: "Give the note a title.", denied: "Only Flo Media staff can change notes.", failed: "That didn't work. Try again.",
};

type Note = { id: number; title: string; details: string; status: string; created_at: string; done_at: string | null };

export default async function Overview({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ note?: string }>;
}) {
  const [{ slug }, { note }] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  const staff = canOperate(role);
  const tz = client.business_timezone;

  let notes: Note[] = [];
  if (staff) {
    const { supabase } = await requireUser();
    const { data } = await supabase.from("client_notes").select("id, title, details, status, created_at, done_at")
      .eq("client_id", client.id).order("created_at", { ascending: false }).limit(100);
    notes = (data ?? []) as Note[];
  }
  const open = notes.filter((n) => n.status === "open");
  const done = notes.filter((n) => n.status === "done").slice(0, 10);
  const hidden = (name: string, value: string | number) => <input type="hidden" name={name} value={value} />;

  return (
    <>
      <h1>{client.name}</h1>
      <p className="sub">Overview</p>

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
        <h3>Performance</h3>
        <p className="empty">
          No metrics yet. KPIs appear once ingestion, the lead ledger and reconciliation checks are live
          (Phase 1). Nothing on this screen is estimated or sample data.
        </p>
      </section>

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
