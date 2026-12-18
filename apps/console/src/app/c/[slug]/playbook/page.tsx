import {
  CHANNEL_LABEL, DEFAULT_STAGE_LABEL, GOAL_METRIC_LABEL, GOAL_METRICS, GOAL_PERIODS, LEAD_CHANNELS, LEAD_STATUSES,
} from "@flo-os/contracts";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { loadSetup } from "@/lib/playbook";
import {
  addGoal, addSource, deleteGoal, deleteSource, saveFocus, saveRules, saveStages, updateSource,
} from "./actions";

export const dynamic = "force-dynamic";

export default async function PlaybookPage({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ msg?: string; err?: string }>;
}) {
  const [{ slug }, { msg, err }] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  const { supabase } = await requireUser();
  const setup = await loadSetup(supabase, client.id);
  const pb = setup.playbook;
  const staff = canOperate(role);
  const ro = !staff;
  const Slug = () => <input type="hidden" name="slug" value={slug} />;
  const channelOptions = LEAD_CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>);

  return (
    <>
      <h1>Playbook</h1>
      <p className="sub">
        {client.name} · how this client works: their goals, their lead sources, their stage names and how numbers are counted.
        {ro && " Flo Media sets this up with you; ask us to change anything."}
      </p>
      {msg && <p className="banner">{msg}</p>}
      {err && <p className="banner err">{err}</p>}

      <section className="card pb-section" id="focus">
        <h3>Goals & tactics, in their words</h3>
        <p className="fine">What the business is trying to achieve and how it markets. Flo Media's AI reads this before suggesting anything.</p>
        <form action={saveFocus} className="grid-form">
          <Slug />
          <label className="wide">Business goals
            <textarea name="business_goals" rows={3} defaultValue={pb.business_goals} disabled={ro}
              placeholder="e.g. Fill the fall schedule with siding replacements over $25k; grow decking in Placer County" />
          </label>
          <label className="wide">Marketing tactics & notes
            <textarea name="marketing_notes" rows={4} defaultValue={pb.marketing_notes} disabled={ro}
              placeholder="e.g. Hardie Alliance leads close best; Angi is on watch; the call center only logs leads after booking, so its set rate looks perfect" />
          </label>
          {staff && <div className="row wide"><button>Save</button></div>}
        </form>
      </section>

      <section className="card pb-section" id="goals">
        <h3>Targets</h3>
        {setup.goals.length === 0 ? <p className="empty">No targets yet.</p> : (
          <table><tbody>{setup.goals.map((g) => (
            <tr key={g.id}>
              <td>{GOAL_METRIC_LABEL[g.metric]} per {g.period}</td>
              <td>{g.metric === "revenue" ? `$${g.target.toLocaleString()}` : g.metric === "close_rate" ? `${g.target}%` : g.target}</td>
              <td className="fine">{g.lead_source_id ? setup.sourceById.get(g.lead_source_id)?.name : g.channel ? CHANNEL_LABEL[g.channel] : "All sources"}{g.note ? ` · ${g.note}` : ""}</td>
              <td>{staff && <form action={deleteGoal}><Slug /><input type="hidden" name="id" value={g.id} /><button className="link">Remove</button></form>}</td>
            </tr>
          ))}</tbody></table>
        )}
        {staff && (
          <form action={addGoal} className="row" style={{ marginTop: 10, flexWrap: "wrap" }}>
            <Slug />
            <select name="metric" defaultValue="leads">{GOAL_METRICS.map((m) => <option key={m} value={m}>{GOAL_METRIC_LABEL[m]}</option>)}</select>
            <select name="period" defaultValue="month">{GOAL_PERIODS.map((p) => <option key={p} value={p}>per {p}</option>)}</select>
            <input name="target" placeholder="Target" inputMode="decimal" style={{ width: 110 }} required />
            <select name="scope" defaultValue="">
              <option value="">All sources</option>
              <optgroup label="Channel">{LEAD_CHANNELS.map((c) => <option key={c} value={`channel:${c}`}>{CHANNEL_LABEL[c]}</option>)}</optgroup>
              <optgroup label="Source">{setup.sources.map((s) => <option key={s.id} value={`source:${s.id}`}>{s.name}</option>)}</optgroup>
            </select>
            <input name="note" placeholder="Note (optional)" style={{ width: 180 }} />
            <button>Add target</button>
          </form>
        )}
      </section>

      <section className="card pb-section" id="sources">
        <h3>Lead sources</h3>
        <p className="fine">Name them the way the client talks about them. The channel is what lets FLO.OS compare across clients. Sources with leads can't be deleted; switch them off instead.</p>
        <div className="scroll-x">
          <table className="pb-table">
            <thead><tr><th>Name</th><th>Channel</th><th>Order</th><th>Options</th><th></th></tr></thead>
            <tbody>{setup.sources.map((s) => (
              <tr key={s.id} style={s.active ? undefined : { opacity: 0.55 }}>
                <td colSpan={5} style={{ padding: 0 }}>
                  <form action={updateSource} className="row" style={{ gap: 8, padding: "6px 0" }}>
                    <Slug /><input type="hidden" name="id" value={s.id} />
                    <input type="text" name="name" defaultValue={s.name} disabled={ro} style={{ width: 200 }} aria-label="Name" />
                    <select name="channel" defaultValue={s.channel} disabled={ro} style={{ width: 240 }} aria-label="Channel">{channelOptions}</select>
                    <input name="sort_order" defaultValue={s.sort_order} disabled={ro} style={{ width: 60 }} inputMode="numeric" aria-label="Order" />
                    <span className="checks">
                      <label><input type="checkbox" name="is_paid" defaultChecked={s.is_paid} disabled={ro} />Paid</label>
                      <label><input type="checkbox" name="watch" defaultChecked={s.watch} disabled={ro} />Watch</label>
                      <label><input type="checkbox" name="active" defaultChecked={s.active} disabled={ro} />In use</label>
                    </span>
                    {staff && <button className="secondary">Save</button>}
                    {staff && <button className="link" formAction={deleteSource}>Delete</button>}
                  </form>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {staff && (
          <form action={addSource} className="row" style={{ marginTop: 10, flexWrap: "wrap" }}>
            <Slug />
            <input name="name" placeholder="New source, e.g. Hardie Alliance" required style={{ width: 220 }} />
            <select name="channel" defaultValue="other">{channelOptions}</select>
            <input name="sort_order" placeholder="Order" style={{ width: 70 }} inputMode="numeric" />
            <label className="checks"><input type="checkbox" name="is_paid" />Paid</label>
            <button>Add source</button>
          </form>
        )}
      </section>

      <section className="card pb-section" id="stages">
        <h3>Pipeline stages</h3>
        <p className="fine">Rename stages to match the client's words, and switch off ones they don't use. Underneath they stay the same steps, so reports still line up.</p>
        <form action={saveStages}>
          <Slug />
          <table className="pb-table"><tbody>{LEAD_STATUSES.map((s) => (
            <tr key={s}>
              <td style={{ width: 170 }} className="fine">{DEFAULT_STAGE_LABEL[s]}</td>
              <td><input type="text" name={`label_${s}`} defaultValue={pb.stage_labels[s] ?? ""} placeholder={DEFAULT_STAGE_LABEL[s]} disabled={ro} maxLength={40} /></td>
              <td style={{ width: 120 }}>
                <label className="checks"><input type="checkbox" name={`use_${s}`} defaultChecked={!pb.hidden_stages.includes(s)}
                  disabled={ro || s === "new" || s === "won"} />Used</label>
              </td>
            </tr>
          ))}</tbody></table>
          {staff && <div className="row"><button>Save stages</button></div>}
        </form>
      </section>

      <section className="card pb-section" id="rules">
        <h3>How numbers are counted</h3>
        <form action={saveRules} className="grid-form">
          <Slug />
          <label>Close rate is
            <select name="close_rate_basis" defaultValue={pb.close_rate_basis} disabled={ro}>
              <option value="leads">Won ÷ all leads</option>
              <option value="appointments">Won ÷ {setup.label("booked").toLowerCase()}</option>
            </select>
          </label>
          <label>Weeks start on
            <select name="week_starts_on" defaultValue={String(pb.week_starts_on)} disabled={ro}>
              <option value="0">Sunday</option><option value="1">Monday</option>
            </select>
          </label>
          <label>A job counts as won when
            <select name="win_definition" defaultValue={pb.win_definition} disabled={ro}>
              <option value="status">Its stage is set to {setup.label("won")}</option>
              <option value="signed_contract">A contract is signed in the CRM (once connected)</option>
            </select>
          </label>
          <label className="checks" style={{ alignSelf: "end" }}>
            <input type="checkbox" name="spam_counts" defaultChecked={pb.spam_counts} disabled={ro} />Count spam / junk as leads
          </label>
          {staff && <div className="row wide"><button>Save rules</button></div>}
        </form>
        <p className="fine">Leads are counted in the period they came in, in {client.business_timezone.replace("_", " ")} time. Full definitions: docs/decisions/0005.</p>
      </section>
    </>
  );
}
