import Link from "next/link";
import { notFound } from "next/navigation";
import { CHANNEL_LABEL, LEAD_CHANNELS, type LeadChannel } from "@flo-os/contracts";
import { listClients, requireUser } from "@/lib/access";
import { dayIn } from "@/lib/time";
import { addMemory, deleteMemory, recordResult } from "./actions";

export const dynamic = "force-dynamic";

const KIND_LABEL = { decision: "Decision", observation: "Observation", outcome: "Outcome", client_feedback: "Client feedback", lesson: "Lesson" } as const;
const VERDICT_LABEL = { pending: "Pending", worked: "Worked", did_not_work: "Didn't work", mixed: "Mixed", unclear: "Unclear" } as const;

type Row = {
  id: string; client_id: string | null; kind: keyof typeof KIND_LABEL; title: string; details: string;
  channel: LeadChannel | null; tags: string[]; happened_on: string; expected: string | null;
  review_on: string | null; result: string | null; verdict: keyof typeof VERDICT_LABEL;
  origin: "manual" | "auto_change" | "auto_observation"; why_pending: boolean;
  metric: { metric: string; comparator: string; target: number; channel?: string } | null;
  measured: { value: number | null } | null; suggested_verdict: keyof typeof VERDICT_LABEL | null;
};
const METRIC_LABEL: Record<string, string> = { leads: "Leads", appointments: "Appointments", won: "Jobs won", revenue: "Revenue ($)", close_rate: "Close rate (%)" };
const ORIGIN_LABEL = { manual: "", auto_change: "Auto-logged", auto_observation: "Spotted by FLO.OS" } as const;

export default async function Memory({ searchParams }: { searchParams: Promise<{ client?: string; msg?: string; err?: string }> }) {
  const { supabase, user } = await requireUser();
  const { data: admin } = await supabase.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!admin) notFound(); // invisible to everyone but Flo Media admins

  const { client: filter, msg, err } = await searchParams;
  const clients = await listClients();
  const name = new Map(clients.map((c) => [c.id, c.name]));
  let q = supabase.from("flo_memory").select("*").order("happened_on", { ascending: false }).order("created_at", { ascending: false }).limit(300);
  if (filter === "all-clients") q = q.is("client_id", null);
  else if (filter) q = q.eq("client_id", filter);
  const { data } = await q;
  const items = (data ?? []) as Row[];
  const today = dayIn();
  const due = items.filter((i) => i.verdict === "pending" && i.review_on && i.review_on <= today);
  const noWhy = items.filter((i) => i.why_pending).length;

  return (
    <main style={{ maxWidth: 1000, margin: "0 auto", padding: 24 }}>
      <p className="fine"><Link href="/">← Back to FLO.OS</Link></p>
      <h1>FLO memory</h1>
      <p className="sub">Private to Flo Media admins. Every decision, what you expected, and what actually happened: the record FLO.OS's future AI assistant will learn from.</p>
      {msg && <p className="banner">{msg}</p>}
      {err && <p className="banner err">{err}</p>}

      <section className="card">
        <h3>Record something</h3>
        <form action={addMemory} className="grid-form">
          <label>Client
            <select name="client_id" defaultValue={filter && filter !== "all-clients" ? filter : ""}>
              <option value="">All clients / general</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>Type
            <select name="kind" defaultValue="decision">
              {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="wide">What happened / what we did<input name="title" required maxLength={200} placeholder="e.g. Moved $500/mo from Angi to Google Ads" /></label>
          <label className="wide">Why, and the context<textarea name="details" rows={3} placeholder="The numbers, the reasoning, who decided" /></label>
          <label>Channel
            <select name="channel" defaultValue=""><option value="">—</option>{LEAD_CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}</select>
          </label>
          <label>Date<input name="happened_on" type="date" defaultValue={today} /></label>
          <label className="wide">What we expect to happen (optional)<input name="expected" maxLength={1000} placeholder="e.g. Cost per appointment drops below $250" /></label>
          <label>Check the result on<input name="review_on" type="date" /></label>
          <fieldset className="wide" style={{ border: "1px dashed var(--line, #ccc)", borderRadius: 8, padding: 8 }}>
            <legend className="fine">Optional: let FLO.OS check it for you (needs a client and a check date)</legend>
            <div className="row" style={{ gap: 6 }}>
              <select name="m_metric" defaultValue=""><option value="">No automatic check</option>{Object.entries(METRIC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              <select name="m_cmp" defaultValue="at_least"><option value="at_least">at least</option><option value="at_most">at most</option></select>
              <input name="m_target" type="number" step="any" placeholder="target" style={{ width: 110 }} />
              <span className="fine">from the date above to the check date (uses the channel if you picked one)</span>
            </div>
          </fieldset>
          <label>Tags <small>comma separated</small><input name="tags" placeholder="budget, angi, siding" /></label>
          <div className="row wide"><button>Save to memory</button></div>
        </form>
      </section>

      {noWhy > 0 && <p className="banner">{noWhy} auto-logged change{noWhy > 1 ? "s are" : " is"} missing a why. Add one below.</p>}
      {due.length > 0 && (
        <p className="banner">{due.length} decision{due.length > 1 ? "s are" : " is"} due for a result check. Record what happened below.</p>
      )}

      <section className="card">
        <div className="wh">
          <h3>Entries</h3>
          <form className="row" action="/memory">
            <select name="client" defaultValue={filter ?? ""}>
              <option value="">Everything</option>
              <option value="all-clients">General (no client)</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button className="secondary">Filter</button>
          </form>
        </div>
        {items.length === 0 ? <p className="empty">Nothing recorded yet.</p> : (
          <table><tbody>{items.map((i) => (
            <tr key={i.id}>
              <td style={{ width: 120 }} className="fine">{i.happened_on}<div>{KIND_LABEL[i.kind]}</div>{ORIGIN_LABEL[i.origin] && <div><i>{ORIGIN_LABEL[i.origin]}</i></div>}</td>
              <td>
                <b>{i.title}</b>
                <div className="fine">{i.client_id ? name.get(i.client_id) ?? "Deleted client" : "General"}{i.channel ? ` · ${CHANNEL_LABEL[i.channel]}` : ""}{i.tags.length ? ` · ${i.tags.join(", ")}` : ""}</div>
                {i.details && <p style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>{i.details}</p>}
                {i.expected && <div className="fine">Expected: {i.expected}{i.review_on ? ` (check ${i.review_on})` : ""}</div>}
                {i.metric && <div className="fine">Auto-check: {METRIC_LABEL[i.metric.metric]} {i.metric.comparator === "at_most" ? "≤" : "≥"} {i.metric.target}{i.metric.channel ? ` (${CHANNEL_LABEL[i.metric.channel as LeadChannel]})` : ""}</div>}
                {i.measured && <div className="fine"><b>Measured: {i.measured.value ?? "no data"}</b>{i.suggested_verdict && i.verdict === "pending" ? ` → FLO.OS suggests "${VERDICT_LABEL[i.suggested_verdict]}". Confirm or change it below.` : ""}</div>}
                {i.result && <div className="fine">Result: {i.result}</div>}
                <form action={recordResult} className="row" style={{ gap: 6, marginTop: 6 }}>
                  <input type="hidden" name="id" value={i.id} />
                  {i.why_pending && <input name="why" placeholder="Why? (missing)" style={{ minWidth: 200 }} />}
                  <select name="verdict" defaultValue={i.verdict === "pending" && i.suggested_verdict ? i.suggested_verdict : i.verdict}>{Object.entries(VERDICT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                  <input name="result" defaultValue={i.result ?? ""} placeholder="What actually happened" style={{ minWidth: 260 }} />
                  <button className="secondary">Save</button>
                  <button className="link" formAction={deleteMemory}>Delete</button>
                </form>
              </td>
            </tr>
          ))}</tbody></table>
        )}
      </section>
    </main>
  );
}
