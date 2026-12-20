import Link from "next/link";
import { CHANNEL_LABEL, GOAL_METRIC_LABEL, type Lead, type LeadChannel } from "@flo-os/contracts";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { goalProgress, loadSetup, periodRange, summarize, type Summary } from "@/lib/playbook";
import { AddLead } from "./add-lead";
import { deleteLead, updateLead } from "./actions";

export const dynamic = "force-dynamic";

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);

export default async function LeadLedger({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { client, role } = await getClientContext(slug);
  const { supabase } = await requireUser();
  const tz = client.business_timezone;
  const setup = await loadSetup(supabase, client.id);
  const pb = setup.playbook;

  // Enough history for the 90-day view and any year goal.
  const since = new Date(Math.min(Date.now() - 90 * 864e5, periodRange("year", tz).start.getTime())).toISOString();
  const { data, error } = await supabase.from("leads")
    .select("id, client_id, received_at, lead_source_id, contact_name, phone, email, service, zip, notes, status, job_value, won_at, appointment_at, external_source")
    .eq("client_id", client.id).gte("received_at", since).order("received_at", { ascending: false }).limit(2000);
  if (error) throw new Error(error.message);
  const all = (data ?? []) as Lead[];
  const leads90 = all.filter((l) => Date.parse(l.received_at) >= Date.now() - 90 * 864e5);
  const s30 = summarize(leads90.filter((l) => Date.parse(l.received_at) >= Date.now() - 30 * 864e5), pb);
  const s90 = summarize(leads90, pb);

  const group = <K,>(key: (l: Lead) => K) => {
    const m = new Map<K, Lead[]>();
    for (const l of leads90) m.set(key(l), [...(m.get(key(l)) ?? []), l]);
    return [...m.entries()].map(([k, v]) => ({ k, s: summarize(v, pb) })).filter((r) => r.s.leads > 0)
      .sort((a, b) => b.s.leads - a.s.leads);
  };
  const bySource = group((l) => l.lead_source_id);
  const byChannel = group((l) => setup.sourceById.get(l.lead_source_id)?.channel ?? ("other" as LeadChannel));
  const staff = canOperate(role);
  const activeSources = setup.sources.filter((s) => s.active);
  const stages = setup.stages.map((k) => ({ key: k, label: setup.label(k) }));
  const apptWord = setup.label("booked");
  const closeNote = pb.close_rate_basis === "appointments" ? `won ÷ ${apptWord.toLowerCase()}` : "won ÷ leads";

  const row = (s: Summary) => (
    <><td>{s.leads}</td><td>{s.appointments}</td><td>{s.won}</td><td>{pct(s.closeRate)}</td><td>{usd(s.revenue)}</td></>
  );

  return (
    <>
      <div className="wh">
        <div>
          <h1>Lead ledger</h1>
          <p className="sub">{client.name} · every lead and what it turned into. {pb.spam_counts ? "Spam is counted as a lead." : "Spam is left out of totals."}</p>
        </div>
        <Link href={`/c/${slug}/playbook`} className="fine">How this client counts →</Link>
      </div>

      {setup.goals.length > 0 && (
        <section className="card">
          <h3>Goals</h3>
          <table><tbody>{setup.goals.map((g) => {
            const p = goalProgress(g, all, setup, tz);
            const scope = g.lead_source_id ? setup.sourceById.get(g.lead_source_id)?.name
              : g.channel ? CHANNEL_LABEL[g.channel] : "All sources";
            const fmt = (n: number) => g.metric === "revenue" ? usd(n) : g.metric === "close_rate" ? `${Math.round(n)}%` : String(Math.round(n));
            const ahead = g.metric === "close_rate" ? p.actual >= g.target : p.pct >= p.elapsed;
            return (
              <tr key={g.id}>
                <td>{GOAL_METRIC_LABEL[g.metric]} · {p.label}<div className="fine">{scope}{g.note ? ` · ${g.note}` : ""}</div></td>
                <td style={{ width: "40%" }}>
                  <div className="bar"><span style={{ width: `${Math.min(100, p.pct * 100)}%` }} className={ahead ? "ok" : "behind"} /><i style={{ left: `${p.elapsed * 100}%` }} /></div>
                </td>
                <td style={{ textAlign: "right" }}>{fmt(p.actual)} of {fmt(g.target)}
                  <div className="fine">{g.metric === "close_rate" ? (ahead ? "At target" : "Below target") : ahead ? "On pace" : "Behind pace"}</div></td>
              </tr>
            );
          })}</tbody></table>
          <p className="fine">Counted by the date each lead came in ({tz.replace("_", " ")}). The line marks how far through the period we are.</p>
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
            <p className="fine">{x.leads ? `Close rate ${pct(x.closeRate)} (${closeNote}) · set rate ${pct(x.setRate)}` : "No leads logged yet."}</p>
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
