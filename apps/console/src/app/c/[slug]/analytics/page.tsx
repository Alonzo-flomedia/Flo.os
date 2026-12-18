import type { Lead, LeadSource } from "@flo-os/contracts";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { AddLead } from "./add-lead";
import { deleteLead, updateLead } from "./actions";
import { SOURCE_LABEL, STATUS_LABEL } from "./labels";
import { LEAD_STATUSES } from "@flo-os/contracts";

export const dynamic = "force-dynamic";

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
const REACHED_BOOKED = new Set(["booked", "quoted", "won"]);

function summarize(leads: Lead[]) {
  const real = leads.filter((l) => l.status !== "spam");
  const won = real.filter((l) => l.status === "won");
  return {
    leads: real.length,
    booked: real.filter((l) => REACHED_BOOKED.has(l.status)).length,
    won: won.length,
    revenue: won.reduce((a, l) => a + Number(l.job_value ?? 0), 0),
  };
}

export default async function LeadLedger({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { client, role } = await getClientContext(slug);
  const { supabase } = await requireUser();

  const since = new Date(Date.now() - 90 * 864e5).toISOString();
  const { data, error } = await supabase.from("leads")
    .select("id, client_id, received_at, source, contact_name, phone, email, service, zip, notes, status, job_value, won_at")
    .eq("client_id", client.id).gte("received_at", since).order("received_at", { ascending: false }).limit(500);
  if (error) throw new Error(error.message);
  const leads = (data ?? []) as Lead[];
  const cut30 = Date.now() - 30 * 864e5;
  const s30 = summarize(leads.filter((l) => Date.parse(l.received_at) >= cut30));
  const s90 = summarize(leads);

  const bySource = new Map<LeadSource, Lead[]>();
  for (const l of leads) if (l.status !== "spam") bySource.set(l.source, [...(bySource.get(l.source) ?? []), l]);
  const sources = [...bySource.entries()].map(([k, v]) => ({ k, ...summarize(v) })).sort((a, b) => b.leads - a.leads);
  const staff = canOperate(role);

  return (
    <>
      <h1>Lead ledger</h1>
      <p className="sub">{client.name} · every call, form and referral, and what it turned into. Spam is left out of totals.</p>

      <div className="widgets">
        {[["Last 30 days", s30], ["Last 90 days", s90]].map(([label, s]) => {
          const x = s as ReturnType<typeof summarize>;
          return (
            <section key={label as string} className="card">
              <h3>{label as string}</h3>
              <div className="stats">
                <div><span>Leads</span><strong>{x.leads}</strong></div>
                <div><span>Booked</span><strong>{x.booked}</strong></div>
                <div><span>Won</span><strong>{x.won}</strong></div>
                <div><span>Won revenue</span><strong>{usd(x.revenue)}</strong></div>
              </div>
              <p className="fine">{x.leads ? `Close rate ${Math.round((x.won / x.leads) * 100)}%` : "No leads logged yet."}</p>
            </section>
          );
        })}
      </div>

      <section className="card">
        <h3>By source · last 90 days</h3>
        {sources.length === 0 ? <p className="empty">Nothing yet. Add leads below, or they'll arrive automatically once call tracking and the CRM are connected.</p> : (
          <table>
            <thead><tr><th>Source</th><th>Leads</th><th>Booked</th><th>Won</th><th>Won revenue</th></tr></thead>
            <tbody>{sources.map((r) => (
              <tr key={r.k}><td>{SOURCE_LABEL[r.k]}</td><td>{r.leads}</td><td>{r.booked}</td><td>{r.won}</td><td>{usd(r.revenue)}</td></tr>
            ))}</tbody>
          </table>
        )}
      </section>

      <section className="card">
        <div className="wh"><h3>Leads</h3><AddLead clientId={client.id} slug={slug} /></div>
        {leads.length === 0 ? <p className="empty">No leads in the last 90 days.</p> : (
          <div className="scroll-x">
            <table className="leads">
              <thead><tr><th>Received</th><th>Contact</th><th>Source</th><th>Service</th><th>Status · value</th><th></th></tr></thead>
              <tbody>{leads.map((l) => (
                <tr key={l.id}>
                  <td>{new Date(l.received_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: client.business_timezone })}</td>
                  <td>{l.contact_name ?? "—"}<div className="fine">{[l.phone, l.email].filter(Boolean).join(" · ")}</div></td>
                  <td>{SOURCE_LABEL[l.source]}</td>
                  <td>{l.service ?? "—"}{l.zip && <div className="fine">{l.zip}</div>}</td>
                  <td>
                    <form action={updateLead} className="row" style={{ gap: 6 }}>
                      <input type="hidden" name="lead" value={l.id} />
                      <input type="hidden" name="slug" value={slug} />
                      <select name="status" defaultValue={l.status} aria-label="Status">
                        {LEAD_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                      </select>
                      <input name="job_value" defaultValue={l.job_value ?? ""} placeholder="$ value" inputMode="decimal" style={{ width: 96 }} aria-label="Job value" />
                      <button className="secondary">Update</button>
                    </form>
                  </td>
                  <td>{staff && (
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
