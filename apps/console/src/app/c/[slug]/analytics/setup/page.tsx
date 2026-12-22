import Link from "next/link";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { formatMoney, sourceColors } from "@/lib/reporting";
import {
  deleteSpendLine, endJobGroup, saveCountedSources, saveCountingRules, saveJobGroup, saveSalesperson, saveSpendLine,
} from "../report-actions";

export const dynamic = "force-dynamic";

const CATEGORY: Record<string, string> = {
  ad_spend: "Ad spend", management: "Management fee", subscription: "Subscription",
  commercial_campaigns: "Commercial campaigns", print_marketing: "Print marketing",
};
const PROVIDER: Record<string, string> = { google_ads: "Google Ads", meta_ads: "Meta" };

type Line = { id: string; name: string; category: string; amount: number; frequency: string; annual_display: string; start_date: string; end_date: string | null };

export default async function ReportingSetup({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ msg?: string }>;
}) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  const { supabase } = await requireUser();
  const staff = canOperate(role);
  const id = client.id;
  const { data: fin } = await supabase.rpc("my_financials", { p_client: id });
  const [src, pb, ppl, grp, lines, tags, accts, conns] = await Promise.all([
    supabase.from("lead_sources").select("id, name, counted, active, color").eq("client_id", id).order("sort_order").order("name"),
    supabase.from("client_playbook").select("*").eq("client_id", id).maybeSingle(),
    supabase.from("salespeople").select("id, name, active").eq("client_id", id).order("sort_order").order("name"),
    supabase.from("crm_job_groups").select("id, name, decision, parent_job_id, child_job_ids, job_numbers, note, active").eq("client_id", id).eq("active", true).order("created_at"),
    supabase.from("spend_lines").select("id, name, category, amount, frequency, annual_display, start_date, end_date").eq("client_id", id).order("category").order("name"),
    supabase.from("spend_line_sources").select("spend_line_id, lead_source_id").eq("client_id", id),
    supabase.from("spend_line_accounts").select("spend_line_id, connection_id, campaign_type").eq("client_id", id),
    supabase.from("connections").select("id, provider, external_account_id, status").eq("client_id", id).in("provider", ["google_ads", "meta_ads"]),
  ]);
  const sources = (src.data ?? []) as { id: string; name: string; counted: boolean; active: boolean; color: string | null }[];
  const colorOf = sourceColors(sources.map((x, i) => ({ ...x, sort_order: i })));
  const p = (pb.data ?? {}) as Record<string, unknown>;
  const weights = { set_rate: 30, avg_job: 30, cpl: 20, cpa: 20, ...((p.ranking_weights as object) ?? {}) };
  const people = (ppl.data ?? []) as { id: string; name: string; active: boolean }[];
  const groups = (grp.data ?? []) as { id: string; name: string; decision: string; child_job_ids: string[]; job_numbers: string[]; note: string }[];
  const tagMap = new Map<string, string[]>();
  for (const t of tags.data ?? []) tagMap.set(t.spend_line_id, [...(tagMap.get(t.spend_line_id) ?? []), t.lead_source_id]);
  const acctMap = new Map<string, { connection_id: string; campaign_type: string | null }[]>();
  for (const a of accts.data ?? []) acctMap.set(a.spend_line_id, [...(acctMap.get(a.spend_line_id) ?? []), a]);
  const adConns = (conns.data ?? []) as { id: string; provider: string; external_account_id: string; status: string }[];
  const name = new Map(sources.map((s) => [s.id, s.name]));
  const hidden = (n: string, v: string) => <input type="hidden" name={n} value={v} />;
  const base = <>{hidden("slug", slug)}</>;

  const lineForm = (l?: Line) => {
    const t = new Set(l ? tagMap.get(l.id) ?? [] : []);
    const a = l ? acctMap.get(l.id) ?? [] : [];
    return (
      <form action={saveSpendLine} className="lead-form">
        {base}{l && hidden("id", l.id)}
        <label>Name<input name="name" defaultValue={l?.name} required maxLength={80} /></label>
        <label>Category<select name="category" defaultValue={l?.category ?? "ad_spend"}>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Amount ($)<input name="amount" defaultValue={l ? String(l.amount) : ""} inputMode="decimal" required /></label>
        <label>How often<select name="frequency" defaultValue={l?.frequency ?? "monthly"}><option value="monthly">Monthly</option><option value="annually">Yearly</option></select></label>
        <label>Yearly amount<select name="annual_display" defaultValue={l?.annual_display ?? "spread"}><option value="spread">Spread ÷12 each month</option><option value="lump">All in the start month</option></select></label>
        <label>Starts<input type="date" name="start_date" defaultValue={l?.start_date} required /></label>
        <label>Ends (optional)<input type="date" name="end_date" defaultValue={l?.end_date ?? ""} /></label>
        <div className="wide"><b>Lead sources</b> <span className="fine">split evenly between the ones you tick; none = not tied to a source</span>
          <div className="checks">{sources.filter((s) => s.counted).map((s) => <label key={s.id}><input type="checkbox" name="source" value={s.id} defaultChecked={t.has(s.id)} />{s.name}</label>)}</div>
        </div>
        <div className="wide"><b>Take the amount from ad accounts</b> <span className="fine">real monthly cost instead of the typed amount; months without synced history use the typed amount</span>
          {adConns.length === 0 ? <p className="fine">No Google Ads or Meta account is connected for this client.</p> : (
            <div className="checks">
              {adConns.map((c) => <label key={c.id}><input type="checkbox" name="account" value={c.id} defaultChecked={a.some((x) => x.connection_id === c.id)} />{PROVIDER[c.provider]} {c.external_account_id}</label>)}
              <label>Google Ads campaign type (optional)<input name="campaign_type" defaultValue={a.find((x) => x.campaign_type)?.campaign_type ?? ""} placeholder="e.g. LOCAL_SERVICES" style={{ width: 170 }} /></label>
            </div>
          )}
        </div>
        <div className="wide"><button>{l ? "Save line" : "Add line"}</button></div>
      </form>
    );
  };

  return (
    <>
      <h1>Reporting setup</h1>
      <p className="sub">{client.name} · what the Weekly to Yearly views count. <Link href={`/c/${slug}/analytics?tab=monthly`}>Back to the reports</Link></p>
      {sp.msg && <p className="banner">{sp.msg}</p>}
      {!staff && <p className="fine">Managed by Flo Media. Ask your Flo Media contact to change anything here.</p>}

      <section className="card" id="rules">
        <h3>Counting rules</h3>
        <form action={saveCountingRules} className="grid-form">
          {base}
          <label>Appointment<select name="appointment_rule" defaultValue={String(p.appointment_rule ?? "stage_or_field")} disabled={!staff}>
            <option value="stage_or_field">Stage reached booked, quoted or won, or the CRM appointment field is filled</option>
            <option value="field_only">Only when the CRM appointment field is filled</option></select></label>
          <label>Jobs with a blank source, or a source not on the counted list<select name="unlisted_sources" defaultValue={String(p.unlisted_sources ?? "count")} disabled={!staff}>
            <option value="count">Count them (new sources are counted automatically)</option>
            <option value="skip">Leave them out (new sources start as not counted)</option></select></label>
          <label>Month boundary<select name="month_boundary" defaultValue={String(p.month_boundary ?? "business_tz")} disabled={!staff}>
            <option value="business_tz">Midnight in the client&apos;s time zone ({client.business_timezone})</option>
            <option value="utc">Midnight UTC (matches older reports)</option></select></label>
          <label>Reports start on <small>older CRM jobs never appear in the views</small><input type="date" name="reporting_starts_on" defaultValue={String(p.reporting_starts_on ?? "")} disabled={!staff} /></label>
          <label>Total spend<select name="includes_untagged" defaultValue={p.spend_total_includes_untagged === false ? "0" : "1"} disabled={!staff}>
            <option value="1">Include lines not tied to a source</option><option value="0">Only lines tied to a source</option></select></label>
          <label>Highlighted row on the weekly scorecard<select name="highlight" defaultValue={String(p.weekly_highlight_source ?? "")} disabled={!staff}>
            <option value="">None</option>{sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <div><b>Source ranking weights</b> <span className="fine">(% of the score)</span>
            <div className="checks">{([["w_set_rate", "Set rate", weights.set_rate], ["w_avg_job", "Average job", weights.avg_job], ["w_cpl", "CPL", weights.cpl], ["w_cpa", "CPA", weights.cpa]] as const)
              .map(([n, l, v]) => <label key={n}>{l}<input name={n} defaultValue={String(v)} inputMode="numeric" style={{ width: 64 }} disabled={!staff} /></label>)}</div>
          </div>
          {staff && <div><button>Save rules</button></div>}
        </form>
      </section>

      <section className="card" id="sources">
        <h3>Counted lead sources and colors</h3>
        <p className="fine">The color is used for the source everywhere in the reports (tables, pies, weekly chart).</p>
        <form action={saveCountedSources}>
          {base}
          <div className="checks">{sources.map((s) => (
            <label key={s.id}>
              <input type="checkbox" name="counted" value={s.id} defaultChecked={s.counted} disabled={!staff} />
              <input type="color" name={`color_${s.id}`} defaultValue={s.color ?? colorOf.get(s.id) ?? "#9ca3af"} disabled={!staff} title={`Color for ${s.name}`} style={{ width: 28, height: 22, padding: 0, border: 0 }} />
              {s.name}{!s.active && <span className="fine"> (inactive)</span>}
            </label>
          ))}</div>
          {staff && <p><button>Save sources and colors</button></p>}
        </form>
      </section>

      <section className="card" id="spend">
        <h3>Spend lines</h3>
        {fin !== true ? <p className="empty">Spend is only shown to people with the financials permission.</p> : (
          <>
            {((lines.data ?? []) as Line[]).length === 0 && <p className="empty">No spend lines yet.</p>}
            <div className="scroll-x"><table>
              <thead><tr><th>Line</th><th>Category</th><th>Amount</th><th>Sources</th><th>Amount from</th><th></th></tr></thead>
              <tbody>{((lines.data ?? []) as Line[]).map((l) => (
                <tr key={l.id}>
                  <td>{l.name}<div className="fine">{l.start_date}{l.end_date ? ` → ${l.end_date}` : ""}</div></td>
                  <td>{CATEGORY[l.category]}</td>
                  <td>{formatMoney(Number(l.amount))} {l.frequency === "annually" ? `/ yr (${l.annual_display === "lump" ? "start month" : "÷12"})` : "/ mo"}</td>
                  <td>{(tagMap.get(l.id) ?? []).map((s) => name.get(s)).join(", ") || <span className="fine">not tied to a source</span>}</td>
                  <td>{(acctMap.get(l.id) ?? []).length ? (acctMap.get(l.id) ?? []).map((a) => {
                    const c = adConns.find((x) => x.id === a.connection_id);
                    return c ? `${PROVIDER[c.provider]} ${c.external_account_id}${a.campaign_type ? ` · ${a.campaign_type}` : ""}` : "";
                  }).join(", ") : <span className="fine">typed amount</span>}</td>
                  <td>{staff && (
                    <details><summary className="fine">Edit</summary>{lineForm(l)}
                      <form action={deleteSpendLine}>{base}{hidden("id", l.id)}<button className="link">Remove this line</button></form>
                    </details>
                  )}</td>
                </tr>
              ))}</tbody>
            </table></div>
            {staff && <details><summary><b>Add a spend line</b></summary>{lineForm()}</details>}
          </>
        )}
      </section>

      <section className="card" id="people">
        <h3>Salespeople</h3>
        <p className="fine">New names from the CRM&apos;s sales rep field are added automatically. Inactive people stay in past reports.</p>
        <table><tbody>{people.map((x) => (
          <tr key={x.id}><td>{x.name}</td><td>{x.active ? "Active" : <span className="fine">Inactive</span>}</td>
            <td style={{ textAlign: "right" }}>{staff && <form action={saveSalesperson}>{base}{hidden("id", x.id)}{hidden("active", x.active ? "0" : "1")}<button className="link">{x.active ? "Mark inactive" : "Mark active"}</button></form>}</td></tr>
        ))}</tbody></table>
        {staff && <form action={saveSalesperson} className="row" style={{ marginTop: 10 }}>{base}<input name="name" placeholder="Name, exactly as in the CRM" maxLength={80} /><button className="secondary">Add</button></form>}
      </section>

      <section className="card" id="groups">
        <h3>Job groups</h3>
        <p className="fine">One deal split into several CRM jobs (for example one job per unit). The group counts once, on the main job, with every unit&apos;s approved value. “Not a group” stops jobs from being suggested as a split again.</p>
        {groups.length === 0 ? <p className="empty">No groups.</p> : (
          <table><tbody>{groups.map((g) => (
            <tr key={g.id}>
              <td>{g.name || "—"}{g.note && <div className="fine">{g.note}</div>}</td>
              <td>{g.decision === "group" ? `Group · main job + ${g.child_job_ids.length} unit jobs` : `Not a group · jobs ${g.job_numbers.join(", ")}`}</td>
              <td style={{ textAlign: "right" }}>{staff && <form action={endJobGroup}>{base}{hidden("id", g.id)}<button className="link">End</button></form>}</td>
            </tr>
          ))}</tbody></table>
        )}
        {staff && (
          <details><summary><b>Add a group or a “not a group” decision</b></summary>
            <form action={saveJobGroup} className="lead-form">
              {base}
              <label>Decision<select name="decision"><option value="group">Group: one deal</option><option value="do_not_group">Not a group</option></select></label>
              <label>Name<input name="name" maxLength={120} placeholder="e.g. Hillside HOA" /></label>
              <label>Main job number <small>(groups only)</small><input name="parent" placeholder="e.g. 0123" /></label>
              <label className="wide">Other job numbers<input name="jobs" placeholder="e.g. 0124, 0125, 0126" /></label>
              <label className="wide">Note<input name="note" maxLength={2000} /></label>
              <div className="wide"><button>Save</button></div>
            </form>
          </details>
        )}
      </section>
    </>
  );
}
