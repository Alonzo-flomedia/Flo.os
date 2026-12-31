import Link from "next/link";
import { notFound } from "next/navigation";
import { CHANNEL_LABEL, LEAD_CHANNELS, type LeadChannel } from "@flo-os/contracts";
import { DecideForm } from "@/components/DecideForm";
import { VoiceText } from "@/components/why/VoiceText";
import { listClients, requireUser } from "@/lib/access";
import { CALL_LABEL, dayText, readingText, stageOf, type CardState, type Reading, type Stage, type Verdict } from "@/lib/cards";
import { dayIn } from "@/lib/time";
import { addMemory, deleteMemory, recordResult, saveAction } from "./actions";

export const dynamic = "force-dynamic";

const KIND_LABEL = { decision: "Decision", observation: "Observation", outcome: "Outcome", client_feedback: "Client feedback", lesson: "Lesson" } as const;
const VERDICT_LABEL: Record<Verdict, string> = { pending: "Not checked yet", worked: "Worked", did_not_work: "Didn't work", mixed: "Mixed", unclear: "Can't tell" };
const METRIC_LABEL: Record<string, string> = { leads: "Leads", appointments: "Appointments", won: "Jobs won", revenue: "Revenue ($)", close_rate: "Close rate (%)" };
const STAGES: { key: Exclude<Stage, "log">; title: string; empty: string }[] = [
  { key: "decide", title: "Needs your call", empty: "Nothing is waiting on you." },
  { key: "check", title: "Ready to check", empty: "No results are due." },
  { key: "doing", title: "In progress", empty: "Nothing in progress." },
];
const SHOWN = 30;

type Fix = { id: number; title: string; reason: string | null; page_url: string | null; undone: boolean };
type Row = CardState & {
  id: string; client_id: string | null; kind: keyof typeof KIND_LABEL; title: string; details: string;
  channel: LeadChannel | null; tags: string[]; happened_on: string; expected: string | null; result: string | null;
  origin: "manual" | "auto_change" | "auto_observation"; why_pending: boolean;
  call_why: string | null; cause: string | null; action: string | null; acted_on: string | null;
  evidence: Reading | null; latest: Reading | null; change: { fixes?: Fix[] } | null;
  metric: { metric: string; comparator: string; target: number; channel?: string } | null;
  measured: { value: number | null } | null; suggested_verdict: Verdict | null;
};

export default async function Decisions({ searchParams }: { searchParams: Promise<{ client?: string; msg?: string; err?: string }> }) {
  const { supabase, user } = await requireUser();
  const { data: admin } = await supabase.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!admin) notFound(); // invisible to everyone but Flo Media admins

  const { client: filter = "", msg, err } = await searchParams;
  const clients = await listClients();
  const name = new Map(clients.map((c) => [c.id, c.name]));
  const query = (open: boolean) => {
    let q = supabase.from("flo_memory").select("*").order("happened_on", { ascending: false }).order("created_at", { ascending: false }).limit(open ? 500 : 200);
    // Open cards are read separately, so a long history can never push one off the page.
    q = open ? q.eq("verdict", "pending").or("needs_call.eq.true,call.in.(act,watch),review_on.not.is.null")
      : q.or("verdict.neq.pending,call.eq.ignore,and(needs_call.eq.false,call.is.null,review_on.is.null)");
    return filter === "all-clients" ? q.is("client_id", null) : filter ? q.eq("client_id", filter) : q;
  };
  const [openRows, restRows] = await Promise.all([query(true), query(false)]);
  if (openRows.error || restRows.error) throw new Error(`decisions query failed: ${(openRows.error ?? restRows.error)!.message}`);
  const today = dayIn();
  const by = (rows: Row[], s: Stage) => rows.filter((r) => stageOf(r, today) === s);
  const open = openRows.data as Row[], rest = restRows.data as Row[];
  const done = by(rest, "done").concat(by(open, "done")), log = by(rest, "log");
  const noWhy = log.filter((i) => i.why_pending).length;
  const card = (r: Row, stage: Stage) => <Card key={r.id} r={r} stage={stage} today={today} filter={filter} client={r.client_id ? name.get(r.client_id) ?? "Switched-off client" : "General"} />;

  return (
    <main style={{ maxWidth: 1000, margin: "0 auto", padding: 24 }}>
      <p className="fine"><Link href="/">← Back to FLO.OS</Link></p>
      <h1>Decisions</h1>
      <p className="sub">Private to Flo Media admins. What happened, what you decided, what was done and whether it worked.</p>
      {msg && <p className="banner">{msg}</p>}
      {err && <p className="banner err">{err}</p>}

      <form className="row" action="/memory" style={{ marginBottom: 16 }}>
        <select name="client" defaultValue={filter} aria-label="Client">
          <option value="">Every client</option>
          <option value="all-clients">General (no client)</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button className="secondary">Show</button>
      </form>

      <details className="card" id="new">
        <summary><b>Add a card</b></summary>
        <form action={addMemory} className="grid-form" style={{ marginTop: 12 }}>
          <input type="hidden" name="filter" value={filter} />
          <label>What is it?
            <select name="type" defaultValue="decide">
              <option value="decide">A problem or idea I need to decide on</option>
              <option value="act">Something we&apos;re doing, or already did</option>
              <option value="watch">Something to keep an eye on</option>
              <option value="client_feedback">Client feedback</option>
              <option value="lesson">A lesson learned</option>
              <option value="observation">Something I noticed</option>
            </select>
          </label>
          <label>Client
            <select name="client_id" defaultValue={filter !== "all-clients" ? filter : ""}>
              <option value="">All clients / general</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>In one line<input name="title" required maxLength={200} placeholder="e.g. Try Google Ads for roofing" /></label>
          <div><b style={{ fontWeight: 500 }}>Why, and the context</b><VoiceText name="details" label="Why, and the context" rows={3} maxLength={8000} placeholder="Who brought it up, the numbers, the reasoning" /></div>
          <label>Channel
            <select name="channel" defaultValue=""><option value="">—</option>{LEAD_CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}</select>
          </label>
          <label>What was done <small>leave blank if nothing yet</small><input name="action" maxLength={4000} placeholder="e.g. Rewrote two service pages" /></label>
          <label>Date<input name="happened_on" type="date" defaultValue={today} max={today} /></label>
          <label>Check the result on <small>optional</small><input name="review_on" type="date" /></label>
          <details>
            <summary className="fine">More options</summary>
            <div className="grid-form" style={{ marginTop: 8 }}>
              <label>What we expect to happen<input name="expected" maxLength={1000} placeholder="e.g. 10 more leads a month" /></label>
              <label>Tags <small>comma separated</small><input name="tags" placeholder="budget, roofing" /></label>
              <fieldset style={{ border: "1px dashed var(--line)", borderRadius: 8, padding: 8 }}>
                <legend className="fine">Let FLO.OS check it (needs a client and a check date)</legend>
                <div className="row" style={{ gap: 6 }}>
                  <select name="m_metric" defaultValue="" aria-label="Number to check"><option value="">No automatic check</option>{Object.entries(METRIC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                  <select name="m_cmp" defaultValue="at_least" aria-label="At least or at most"><option value="at_least">at least</option><option value="at_most">at most</option></select>
                  <input name="m_target" type="number" step="any" placeholder="target" aria-label="Target" style={{ width: 110 }} />
                  <span className="fine">from the date above to the check date, for the channel you picked</span>
                </div>
              </fieldset>
            </div>
          </details>
          <div className="row"><button>Save card</button></div>
        </form>
      </details>

      {STAGES.map(({ key, title, empty }) => {
        const items = by(open, key);
        return (
          <section key={key} className="card">
            <h3>{title}{items.length ? ` (${items.length})` : ""}</h3>
            {items.length === 0 ? <p className="empty">{empty}</p> : items.map((r) => card(r, key))}
          </section>
        );
      })}

      <details className="card">
        <summary><b>Finished</b> <span className="fine">({done.length})</span></summary>
        {done.length === 0 ? <p className="empty">Nothing finished yet.</p> : done.slice(0, SHOWN).map((r) => card(r, "done"))}
        {done.length > SHOWN && <p className="fine">Showing the newest {SHOWN}. Pick a client to narrow it down.</p>}
      </details>

      <details className="card" open={noWhy > 0}>
        <summary><b>Log</b> <span className="fine">({log.length}) changes and observations that need no decision{noWhy ? ` · ${noWhy} missing a why` : ""}</span></summary>
        {log.length === 0 ? <p className="empty">Nothing here yet.</p> : log.slice(0, SHOWN).map((r) => card(r, "log"))}
        {log.length > SHOWN && <p className="fine">Showing the newest {SHOWN}. Pick a client to narrow it down.</p>}
      </details>
    </main>
  );
}

function Card({ r, stage, today, filter, client }: { r: Row; stage: Stage; today: string; filter: string; client: string }) {
  const hidden = <><input type="hidden" name="id" value={r.id} /><input type="hidden" name="filter" value={filter} /></>;
  const fixes = r.change?.fixes ?? [];
  const source = r.origin === "auto_observation" ? "Spotted by FLO.OS" : r.origin === "auto_change" ? "Logged by FLO.OS" : "";
  return (
    <article className="decision">
      <b>{r.title}</b>
      <div className="fine">{[client, dayText(r.happened_on), r.call ? null : KIND_LABEL[r.kind], r.channel && CHANNEL_LABEL[r.channel], source, ...r.tags].filter(Boolean).join(" · ")}</div>
      <dl className="facts">
        {r.evidence && r.call && <><dt>Proof</dt><dd>{readingText(r.evidence)}</dd></>}
        {r.latest && <><dt>Latest reading</dt><dd>{readingText(r.latest)}</dd></>}
        {r.details && !(r.origin === "auto_observation") && <><dt>Context</dt><dd>{r.details}</dd></>}
        {r.cause && <><dt>Likely cause</dt><dd>{r.cause}</dd></>}
        {r.call && <><dt>Your call</dt><dd>{CALL_LABEL[r.call]}{r.call_why ? `: ${r.call_why}` : ""}</dd></>}
        {r.action && <><dt>What was done</dt><dd>{r.action}{r.acted_on ? ` (${dayText(r.acted_on)})` : ""}
          {fixes.length > 0 && <ul>{fixes.map((f) => <li key={f.id}>{f.title}{f.undone ? " (undone)" : ""}{f.reason && <div className="fine">{f.reason}</div>}</li>)}</ul>}</dd></>}
        {r.expected && <><dt>Expected</dt><dd>{r.expected}</dd></>}
        {r.metric && <><dt>Automatic check</dt><dd>{METRIC_LABEL[r.metric.metric]} {r.metric.comparator === "at_most" ? "at most" : "at least"} {r.metric.target}{r.metric.channel ? ` (${CHANNEL_LABEL[r.metric.channel as LeadChannel]})` : ""}{r.measured ? `. Measured: ${r.measured.value ?? "no data"}` : ""}</dd></>}
        {r.review_on && stage !== "done" && <><dt>Check on</dt><dd>{dayText(r.review_on)}</dd></>}
        {r.verdict !== "pending" && <><dt>Result</dt><dd><b>{VERDICT_LABEL[r.verdict]}</b>{r.result ? `: ${r.result}` : ""}</dd></>}
      </dl>

      {stage === "decide" && <DecideForm target={{ id: r.id }} today={today} />}
      {stage === "log" && r.why_pending && (
        <form action={recordResult} className="row" style={{ gap: 6 }}>{hidden}<input type="hidden" name="verdict" value={r.verdict} />
          <input name="why" required placeholder="Why did you change this?" aria-label="Why" style={{ flex: "1 1 260px" }} /><button className="secondary">Save</button></form>
      )}
      {(stage === "doing" || stage === "check") && (
        <Section title={r.action ? "Edit what was done" : "Add what was done"} open={!r.action && r.call === "act"}>
          <form action={saveAction} className="decide-more">{hidden}
            <VoiceText name="action" label="What was done" initial={r.action ?? ""} placeholder="What did you actually do?" />
            <div className="row"><label className="fine">Check on <input name="review_on" type="date" defaultValue={r.review_on ?? ""} /></label><button className="secondary">Save</button></div>
          </form>
        </Section>
      )}
      {stage !== "decide" && stage !== "log" && (
        <Section title={stage === "check" ? "Did it work?" : stage === "done" ? "Change the result" : "Finish early"} open={stage === "check"}>
          <form action={recordResult} className="row" style={{ gap: 6 }}>{hidden}
            <select name="verdict" aria-label="Did it work?" defaultValue={r.verdict === "pending" ? r.suggested_verdict ?? "pending" : r.verdict}>
              {Object.entries(VERDICT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input name="result" defaultValue={r.result ?? ""} maxLength={4000} aria-label="What happened" placeholder="What actually happened" style={{ flex: "1 1 260px" }} />
            <button className="secondary">Save</button>
          </form>
          {r.suggested_verdict && r.verdict === "pending" && <p className="fine">The automatic check suggests &quot;{VERDICT_LABEL[r.suggested_verdict]}&quot;. You decide.</p>}
        </Section>
      )}
      {r.call && stage !== "check" && r.verdict === "pending" && fixes.length === 0 && (
        <Section title="Change your call"><DecideForm target={{ id: r.id }} today={today} start={r.call} why={r.call_why ?? ""} cause={r.cause ?? ""} /></Section>
      )}
      <Section title="Delete">
        <form action={deleteMemory} className="row">{hidden}<span className="fine">This can&apos;t be undone.</span><button className="secondary">Delete this card</button></form>
      </Section>
    </article>
  );
}

function Section({ title, open = false, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return <details open={open} className="decision-more"><summary className="fine">{title}</summary>{children}</details>;
}
