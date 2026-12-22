import type { Client } from "@flo-os/contracts";
import type { ReportData } from "@/lib/report-data";
import { formatMoney, sourceColors, weeklyReport, weeklyStats, type WeekRow } from "@/lib/reporting";
import { WeeklyBars } from "./charts";
import { PrintButton } from "./controls";

const short = (day: string) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function Delta({ now, prev, money }: { now: number; prev: number; money?: boolean }) {
  const d = now - prev;
  if (d === 0) return <small>same as prior wk</small>;
  return <small className={d > 0 ? "ok" : "warn-text"}>{d > 0 ? "▲" : "▼"} {money ? formatMoney(Math.abs(d)) : Math.abs(d)} vs prior wk</small>;
}

export function WeeklyView({ client, data, sp }: { client: Client; data: ReportData; sp: Record<string, string | undefined> }) {
  const n = sp.n === "24" ? 24 : 12;
  const all = weeklyReport(data.input, new Date(), 24);
  const weeks = all.slice(-n);
  const counted = data.input.sources.filter((s) => s.counted);
  const stats = weeklyStats(weeks, counted);
  const colors = sourceColors(data.input.sources);
  const used = counted.filter((s) => weeks.some((w) => (w.leadsBySource.get(s.id) ?? 0) > 0));
  const chart = weeks.map((w) => ({ label: short(w.start), ...Object.fromEntries(used.map((s) => [s.id, w.leadsBySource.get(s.id) ?? 0])) }));
  const last = all[all.length - 1], prior = all[all.length - 2];
  const highlight = data.input.settings.weekly_highlight_source
    ? data.sourcesAll.find((s) => s.id === data.input.settings.weekly_highlight_source)?.name : null;
  const recent = [...weeks].reverse();
  const row = (label: string, f: (w: WeekRow) => string | number) => (
    <tr><td>{label}</td>{recent.map((w) => <td key={w.start}>{f(w)}</td>)}</tr>
  );

  return (
    <div className="report-wide">
      <div className="print-only print-head"><h1>{client.name} — Weekly Performance Report</h1><p>Last {n} completed weeks</p></div>
      <div className="wh no-print">
        <form className="seg" method="get">
          <input type="hidden" name="tab" value="weekly" />
          <button name="n" value="12" className={n === 12 ? "on" : ""}>Last 12 weeks</button>
          <button name="n" value="24" className={n === 24 ? "on" : ""}>Last 24 weeks</button>
        </form>
        <PrintButton title={`${client.name.split(" ")[0]} Last ${n} Weeks Weekly Performance Report`} />
      </div>
      <p className="fine">Weekly counts by activity date (a lead the week it came in, an estimate the week it went out, a job the week it was signed). Monthly counts everything by the date the job was created, so the two won&apos;t add up to each other. Weeks run {data.input.settings.week_starts_on === 1 ? "Monday to Sunday" : "Sunday to Saturday"}, completed weeks only.</p>

      <div className="kpis">
        <div className="kpi"><span>Total weeks tracked</span><strong>{stats.tracked}</strong></div>
        <div className="kpi"><span>Avg leads / week</span><strong>{stats.avgPerWeek.toFixed(1)}</strong></div>
        <div className="kpi"><span>Last 4-week avg</span><strong>{stats.last4Avg.toFixed(1)}</strong></div>
        <div className="kpi"><span>Top channel</span><strong className="small">{stats.top?.name ?? "—"}</strong>{stats.top && <small>{stats.top.leads} leads</small>}</div>
      </div>

      <div className="report-grid">
      <section className="card">
        <h3>Leads per week by source <span className="fine">hover a week for its total</span></h3>
        {used.length === 0 ? <p className="empty">No leads in these weeks.</p>
          : <WeeklyBars data={chart} series={used.map((s) => ({ key: s.id, name: s.name, color: colors.get(s.id)! }))} />}
      </section>

      {last && prior ? (
        <section className="card">
          <h3>Last week · sales pipeline <span className="fine">{short(last.start)} – {short(last.end)}</span></h3>
          <div className="kpis two">
            <div className="kpi"><span>Estimates scheduled</span><strong>{last.scheduled}</strong><Delta now={last.scheduled} prev={prior.scheduled} /><small>Appointments booked</small></div>
            <div className="kpi"><span>Estimates sent</span><strong>{last.sent}</strong><Delta now={last.sent} prev={prior.sent} /><small>First estimate per job</small></div>
            <div className="kpi"><span>Jobs signed</span><strong>{last.signed}</strong><Delta now={last.signed} prev={prior.signed} /><small>First signature per job</small></div>
            <div className="kpi"><span>Signed value</span><strong>{formatMoney(last.signedValue)}</strong><Delta now={last.signedValue} prev={prior.signedValue} money /><small>Value of jobs signed</small></div>
          </div>
        </section>
      ) : <div />}
      </div>

      <section className="card">
        <h3>Weekly scorecard</h3>
        <div className="scroll-x"><table className="num tight">
          <thead><tr><th>Week of</th>{recent.map((w) => <th key={w.start}>{short(w.start)}</th>)}</tr></thead>
          <tbody>
            {row("New leads", (w) => w.leads)}
            {highlight && row(`${highlight} submissions`, (w) => w.highlight)}
            {row("Estimates scheduled", (w) => w.scheduled)}
            {row("Estimates sent", (w) => w.sent)}
            {row("Jobs signed", (w) => w.signed)}
            {row("Signed value", (w) => formatMoney(w.signedValue))}
          </tbody>
        </table></div>
        <p className="fine">Signed value is the first signed estimate only; change orders never count. A unit job in a job group adds its value in the week it was signed.</p>
      </section>
    </div>
  );
}
