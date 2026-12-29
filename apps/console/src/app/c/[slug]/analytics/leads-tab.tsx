import Link from "next/link";
import { CHANNEL_LABEL, GOAL_METRIC_LABEL, type Lead, type LeadChannel } from "@flo-os/contracts";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { allRows } from "@/lib/all-rows";
import { loadSetup } from "@/lib/playbook";
import { closeUnknown, goalProgress, monthTz, periodRange, summarize, type RLead, type Summary } from "@/lib/reporting";
import { dayIn, shiftDay } from "@/lib/time";
import { AddLead } from "./add-lead";
import { deleteLead, updateLead } from "./actions";

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);

type LeadRow = Lead & Pick<RLead, "appointment_set_at">;

/** The Leads tab: every lead and what it turned into (the ledger as it was before the reporting views). */
export async function LeadsTab({ slug }: { slug: string }) {
  const { client, role } = await getClientContext(slug);
  const { supabase } = await requireUser();
  const tz = client.business_timezone;
  const setup = await loadSetup(supabase, client);
  const { playbook: pb, settings } = setup;
  const countTz = monthTz(settings);
  const count = (leads: LeadRow[]) => summarize(leads, setup.sources, settings);

  // Enough history for the 90-day view and any year goal.
  const since = new Date(Math.min(Date.now() - 90 * 864e5, periodRange("year", countTz).start.getTime())).toISOString();
  const all = await allRows<LeadRow>((from, to) => supabase.from("leads")
    .select("id, client_id, received_at, lead_source_id, contact_name, phone, email, service, zip, notes, status, job_value, won_at, appointment_at, appointment_set_at, external_source")
    .eq("client_id", client.id).gte("received_at", since)
    .order("received_at", { ascending: false }).order("id").range(from, to));
  const leads90 = all.filter((l) => Date.parse(l.received_at) >= Date.now() - 90 * 864e5);
  const s30 = count(leads90.filter((l) => Date.parse(l.received_at) >= Date.now() - 30 * 864e5));
  const s90 = count(leads90);

  const group = <K,>(key: (l: LeadRow) => K) => {
    const m = new Map<K, LeadRow[]>();
    for (const l of leads90) m.set(key(l), [...(m.get(key(l)) ?? []), l]);
    return [...m.entries()].map(([k, v]) => ({ k, s: count(v) })).filter((r) => r.s.leads > 0)
      .sort((a, b) => b.s.leads - a.s.leads);
  };
  const bySource = group((l) => l.lead_source_id);
  const byChannel = group((l) => setup.sourceById.get(l.lead_source_id)?.channel ?? ("other" as LeadChannel));
  const staff = canOperate(role);
  const activeSources = setup.sources.filter((s) => s.active);
  const stages = setup.stages.map((k) => ({ key: k, label: setup.label(k) }));
  const apptWord = setup.label("booked");
  // Calls (CallRail): only when this client has CallRail, so no empty numbers are shown.
  const { data: callrail } = await supabase.from("connections").select("id")
    .eq("client_id", client.id).eq("provider", "callrail").limit(1).maybeSingle();
  const today = dayIn(new Date(), tz);
  const { data: callRows } = callrail
    ? await supabase.rpc("call_summary", { p_client: client.id, p_from: shiftDay(today, -89), p_to: today })
    : { data: null };
  type CallRow = { source: string; calls: number; first_time: number; answered: number; good_leads: number; avg_duration_s: number };
  const calls = (callRows ?? []) as CallRow[];
  const callTotal = calls.reduce((t, r) => ({ calls: t.calls + Number(r.calls), first: t.first + Number(r.first_time),
    answered: t.answered + Number(r.answered), good: t.good + Number(r.good_leads) }), { calls: 0, first: 0, answered: 0, good: 0 });
  const mins = (s: number) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "—");
  const share = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "—");
  const closeNote = pb.close_rate_basis === "appointments" ? `won ÷ ${apptWord.toLowerCase()}` : "won ÷ leads";

  const noDates = (s: Summary) => closeUnknown(s.won, settings.close_rate_basis === "appointments" ? s.appointments : s.leads);
  const row = (s: Summary) => (
    <><td>{s.leads}</td><td>{s.appointments}</td><td>{s.won}</td><td>{noDates(s) ? <>—<div className="fine">missing appointment dates</div></> : pct(s.closeRate)}</td><td>{usd(s.revenue)}</td></>
  );

  return (
    <>
      <div className="wh">
        <p className="fine">Every lead and what it turned into. {pb.spam_counts ? "Spam is counted as a lead." : "Spam is left out of totals."}{setup.sources.some((s) => !s.counted) ? " Sources switched off in Reporting setup are listed but not counted." : ""}</p>
        <Link href={`/c/${slug}/playbook`} className="fine">How this client counts →</Link>
      </div>

      {setup.goals.length > 0 && (
        <section className="card">
          <h3>Goals</h3>
          <table><tbody>{setup.goals.map((g) => {
            const p = goalProgress(g, all, setup.sources, settings);
            const scope = g.lead_source_id ? setup.sourceById.get(g.lead_source_id)?.name
              : g.channel ? CHANNEL_LABEL[g.channel] : "All sources";
            const fmt = (n: number) => g.metric === "revenue" ? usd(n) : g.metric === "close_rate" ? `${Math.round(n)}%` : String(Math.round(n));
            const ahead = g.metric === "close_rate" ? !p.unknown && p.actual >= g.target : p.pct >= p.elapsed;
            return (
              <tr key={g.id}>
                <td>{GOAL_METRIC_LABEL[g.metric]} · {p.label}<div className="fine">{scope}{g.note ? ` · ${g.note}` : ""}</div></td>
                <td style={{ width: "40%" }}>
                  <div className="bar"><span style={{ width: `${Math.min(100, p.pct * 100)}%` }} className={ahead ? "ok" : "behind"} /><i style={{ left: `${p.elapsed * 100}%` }} /></div>
                </td>
                <td style={{ textAlign: "right" }}>{p.unknown ? "—" : fmt(p.actual)} of {fmt(g.target)}
                  <div className="fine">{p.unknown ? "Missing appointment dates" : g.metric === "close_rate" ? (ahead ? "At target" : "Below target") : ahead ? "On pace" : "Behind pace"}</div></td>
              </tr>
            );
          })}</tbody></table>
          <p className="fine">Counted by the date each lead came in ({countTz.replace("_", " ")}). The line marks how far through the period we are.</p>
        </section>
      )}

      <div className="widgets">
        {([["Last 30 days", s30], ["Last 90 days", s90]] as const).map(([label, x]) => (
          <section key={label} className="card">
            <h3>{label}</h3>
            <div className="stats">
              <div><span>Leads</span><strong>{x.leads}</strong></div>
              <div><span>{apptWord}</span><strong>{x.appointments}</strong></div>
              <div><span>{setup.label("won")}</span><strong>{x.won}</strong></div>
              <div><span>Won revenue</span><strong>{usd(x.revenue)}</strong></div>
            </div>
            <p className="fine">{x.leads ? `Close rate ${noDates(x) ? "— (missing appointment dates)" : `${pct(x.closeRate)} (${closeNote})`} · set rate ${pct(x.setRate)}` : "No leads logged yet."}</p>
          </section>
        ))}
      </div>

      <section className="card">
        <h3>By source · last 90 days</h3>
        {bySource.length === 0 ? <p className="empty">Nothing yet. Add leads below, or they'll arrive automatically once the CRM is connected.</p> : (
          <div className="scroll-x"><table>
            <thead><tr><th>Source</th><th>Channel</th><th>Leads</th><th>{apptWord}</th><th>Won</th><th>Close</th><th>Revenue</th></tr></thead>
            <tbody>{bySource.map((r) => {
              const src = setup.sourceById.get(r.k);
              return (
                <tr key={r.k}>
                  <td>{src?.name ?? "—"}{src?.watch && <span className="pill pending" style={{ marginLeft: 6 }}>watching</span>}</td>
                  <td className="fine">{src ? CHANNEL_LABEL[src.channel] : ""}{src?.is_paid ? " · paid" : ""}</td>
                  {row(r.s)}
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </section>

      {byChannel.length > 1 && (
        <section className="card">
          <h3>By channel · last 90 days</h3>
          <table>
            <thead><tr><th>Channel</th><th>Leads</th><th>{apptWord}</th><th>Won</th><th>Close</th><th>Revenue</th></tr></thead>
            <tbody>{byChannel.map((r) => <tr key={r.k}><td>{CHANNEL_LABEL[r.k]}</td>{row(r.s)}</tr>)}</tbody>
          </table>
        </section>
      )}

      {callrail && (
        <section className="card">
          <h3>Calls by source · last 90 days</h3>
          {calls.length === 0 ? <p className="empty">No calls yet. They arrive with the next CallRail sync.</p> : (
            <div className="scroll-x"><table>
              <thead><tr><th>Source (CallRail)</th><th>Calls</th><th>First-time callers</th><th>Answered</th><th>Avg talk time</th><th>Marked good lead</th></tr></thead>
              <tbody>
                {calls.map((r) => (
                  <tr key={r.source}><td>{r.source}</td><td>{r.calls}</td><td>{r.first_time}</td>
                    <td>{share(Number(r.answered), Number(r.calls))}</td><td>{mins(r.avg_duration_s)}</td><td>{r.good_leads}</td></tr>
                ))}
                <tr><td><b>All calls</b></td><td><b>{callTotal.calls}</b></td><td><b>{callTotal.first}</b></td>
                  <td><b>{share(callTotal.answered, callTotal.calls)}</b></td><td /><td><b>{callTotal.good}</b></td></tr>
              </tbody>
            </table></div>
          )}
          <p className="fine">Incoming calls from CallRail, by the source CallRail matched them to. Calls are not leads: a caller who becomes a job shows up above through the CRM, so nothing is counted twice. "Marked good lead" is only what someone marked in CallRail.</p>
        </section>
      )}

      <section className="card">
        <div className="wh"><h3>Leads</h3><AddLead clientId={client.id} slug={slug} sources={activeSources} stages={stages} /></div>
        {leads90.length === 0 ? <p className="empty">No leads in the last 90 days.</p> : (
          <div className="scroll-x">
            <table className="leads">
              <thead><tr><th>Received</th><th>Contact</th><th>Source</th><th>Service</th><th>Stage · value</th><th></th></tr></thead>
              <tbody>{leads90.map((l) => (
                <tr key={l.id}>
                  <td>{new Date(l.received_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: tz })}</td>
                  <td>{l.contact_name ?? "—"}<div className="fine">{[l.phone, l.email].filter(Boolean).join(" · ")}</div></td>
                  <td>{setup.sourceById.get(l.lead_source_id)?.name ?? "—"}</td>
                  <td>{l.service ?? "—"}{l.zip && <div className="fine">{l.zip}</div>}</td>
                  <td>
                    {l.external_source ? (
                      // The CRM owns stage and value for synced leads; edit them there.
                      <>{setup.label(l.status)}{l.job_value != null && ` · ${usd(Number(l.job_value))}`}
                        <div className="fine">From {l.external_source === "jobtread" ? "JobTread" : l.external_source}</div></>
                    ) : (
                    <form action={updateLead} className="row" style={{ gap: 6 }}>
                      <input type="hidden" name="lead" value={l.id} />
                      <input type="hidden" name="slug" value={slug} />
                      <select name="status" defaultValue={l.status} aria-label="Stage">
                        {/* A lead already in a stage the client stopped using keeps showing it. */}
                        {(stages.some((s) => s.key === l.status) ? stages : [...stages, { key: l.status, label: setup.label(l.status) }])
                          .map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                      </select>
                      <input name="job_value" defaultValue={l.job_value ?? ""} placeholder="$ value" inputMode="decimal" style={{ width: 96 }} aria-label="Job value" />
                      <button className="secondary">Update</button>
                    </form>
                    )}
                  </td>
                  <td>{staff && !l.external_source && (
                    <form action={deleteLead}>
                      <input type="hidden" name="lead" value={l.id} />
                      <input type="hidden" name="slug" value={slug} />
                      <button className="link">Delete</button>
                    </form>
                  )}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
