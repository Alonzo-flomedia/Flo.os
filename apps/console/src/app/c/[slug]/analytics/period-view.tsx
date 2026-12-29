import Link from "next/link";
import type { Client, EffectiveRole } from "@flo-os/contracts";
import { canOperate } from "@/lib/access";
import type { ReportData } from "@/lib/report-data";
import {
  closeUnknown, formatClose, formatInt, formatMoney, formatPct, monthName, monthOf, periodLabel, periodMonths, periodReport, rankSources,
  salesReport, sourceColors, trend, yearOverYear, type CplMode, type Period, type ViewType, type WonJob,
} from "@/lib/reporting";
import { syncCrmNow } from "../integrations/actions";
import { SourcePies, TrendChart } from "./charts";
import { AutoSelect, DimTabs, SortTable, SpendViews, WonJobs, type SortRow, type WonRow } from "./controls";
import { saveMonth, setPreference } from "./report-actions";

const VIEW_LABEL: Record<ViewType, string> = { monthly: "Monthly", quarterly: "Quarterly", bi_yearly: "Bi-Yearly", yearly: "Yearly" };
const dash = (v: number, ok: boolean, f: (n: number) => string) => (ok ? f(v) : "—");
const num = (v: number, ok: boolean) => (ok && Number.isFinite(v) ? v : null);
const NO_DATES = "— under Close %: more jobs won than appointments, because some won jobs have no appointment date in the CRM.";

export function pickPeriod(view: ViewType, sp: Record<string, string | undefined>, latest: string): Period {
  const year = Number(sp.y) || Number(latest.slice(0, 4));
  const month = Number(latest.slice(5, 7));
  if (view === "monthly") {
    const m = /^\d{4}-\d{2}$/.test(sp.m ?? "") ? sp.m! : latest;
    return { view, year: Number(m.slice(0, 4)), month: Number(m.slice(5, 7)) };
  }
  if (view === "quarterly") return { view, year, quarter: Math.min(4, Math.max(1, Number(sp.q) || Math.ceil(month / 3))) };
  if (view === "bi_yearly") return { view, year, half: Number(sp.h) === 1 || Number(sp.h) === 2 ? Number(sp.h) : month <= 6 ? 1 : 2 };
  return { view, year };
}

export function PeriodView({ slug, client, role, data, view, sp }: {
  slug: string; client: Client; role: EffectiveRole; data: ReportData; view: ViewType; sp: Record<string, string | undefined>;
}) {
  const { input, financials, prefs } = data;
  const s = input.settings;
  const latest = data.months[data.months.length - 1];
  const period = pickPeriod(view, sp, latest);
  const months = periodMonths(period).filter((m) => m <= latest);
  const label = periodLabel(period);
  const staff = canOperate(role);
  const back = `?tab=${view}${view === "monthly" ? `&m=${months[0]}` : `&y=${period.year}${period.quarter ? `&q=${period.quarter}` : ""}${period.half ? `&h=${period.half}` : ""}`}`;
  const multiMonth = months.length > 1;
  const colors = sourceColors(input.sources);
  const closeBase = (x: { appointments: number; leads: number }) => (s.close_rate_basis === "appointments" ? x.appointments : x.leads);

  // Won jobs, as the dialog shows them.
  const wonRow = (w: WonJob): WonRow => ({
    key: w.lead_id, number: w.number, url: w.external_id ? `https://app.jobtread.com/jobs/${w.external_id}` : null,
    customer: w.group ? `${w.group.name} · main job + ${w.group.units} unit jobs` : (w.customer ?? "—"),
    month: multiMonth ? monthName(w.month) : null, rep: w.rep ?? "Unassigned", source: w.source, sold: formatMoney(w.sold),
  });
  const wonTotal = (list: WonJob[]) => formatMoney(list.reduce((a, w) => a + w.sold, 0));
  const sales = data.repReporting ? salesReport(input, months, data.people) : null;
  const note = view === "monthly" ? data.notes.get(months[0]) : undefined;
  const endMonth = months[months.length - 1];

  /** Everything that changes with Hide spend and the CPL mode. Each version is rendered once. */
  const version = (showSpend: boolean, mode: CplMode) => {
    const opt = { mode, amounts: "actual" as const, actuals: data.actuals };
    const r = periodReport(input, months, opt);
    const k = r.kpis;
    const ranked = rankSources(r.rows, s.ranking_weights);
    const pies = {
      leads: r.rows.filter((x) => x.leads > 0).map((x) => ({ name: x.source.name, value: x.leads, color: colors.get(x.source.id)! })),
      sold: r.rows.filter((x) => x.sold > 0).map((x) => ({ name: x.source.name, value: x.sold, color: colors.get(x.source.id)! })),
    };
    const trendData = trend(input, endMonth, opt);
    const yoy = yearOverYear(input, opt, endMonth);

    const cards: { label: string; value: React.ReactNode; hint?: string }[] = [
      { label: "Total leads", value: formatInt(k.leads) },
      { label: "Appointments", value: formatInt(k.appointments) },
      { label: "Set rate", value: formatPct(k.setRate) },
      { label: "Close rate", value: formatClose(k.won, closeBase(k)), hint: closeUnknown(k.won, closeBase(k)) ? "missing appointment dates" : s.close_rate_basis === "appointments" ? "won ÷ appointments" : "won ÷ leads" },
      ...(showSpend ? [
        { label: mode === "ad_only" ? "Ad spend" : "Total spend", value: formatMoney(k.spend), hint: r.estimated ? "includes estimates" : undefined },
        { label: mode === "ad_only" ? "Ad CPL" : "Blended CPL", value: formatMoney(k.cpl) },
        { label: mode === "ad_only" ? "Ad CPA" : "Blended CPA", value: formatMoney(k.cpa) },
      ] : []),
      { label: "Jobs won", value: <WonJobs label={formatInt(k.won)} title={`Jobs won · ${label}`} rows={r.won.map(wonRow)} total={wonTotal(r.won)} /> },
      { label: "Jobs sold ($)", value: formatMoney(k.sold) },
    ];

    // By lead source: every column sorts.
    const srcCols = [
      { label: "Lead source", num: false }, ...(showSpend ? [{ label: "Spend" }] : []), { label: "Leads" }, { label: "Appts" }, { label: "Set %" },
      ...(showSpend ? [{ label: "CPL" }, { label: "CPA" }] : []), { label: "Jobs won" }, { label: "Close %" }, { label: "Jobs sold ($)" },
    ];
    const srcRows: SortRow[] = r.rows.filter((x) => x.leads || x.spend || x.won).map((x) => {
      const cb = closeBase(x);
      const cells: [React.ReactNode, number | string | null][] = [
        [<><span className="dot" style={{ background: colors.get(x.source.id) }} />{x.source.name}</>, x.source.name],
        ...(showSpend ? [[formatMoney(x.spend), x.spend] as [React.ReactNode, number]] : []),
        [x.leads, x.leads], [x.appointments, x.appointments],
        [dash(x.appointments / x.leads, x.leads > 0, formatPct), num(x.appointments / x.leads, x.leads > 0)],
        ...(showSpend ? [
          [dash(x.spend / x.leads, x.leads > 0, formatMoney), num(x.spend / x.leads, x.leads > 0)],
          [dash(x.spend / x.appointments, x.appointments > 0, formatMoney), num(x.spend / x.appointments, x.appointments > 0)],
        ] as [React.ReactNode, number | null][] : []),
        [x.won, x.won], [x.won || cb ? formatClose(x.won, cb) : "—", num(x.won / cb, cb > 0 && !closeUnknown(x.won, cb))], [formatMoney(x.sold), x.sold],
      ];
      return { key: x.source.id, cells: cells.map((c) => c[0]), values: cells.map((c) => c[1]) };
    });
    const sourceTable = (
      <section className="card">
        <h3>By lead source</h3>
        <SortTable cols={srcCols} rows={srcRows} foot={<>
          {showSpend && s.spend_total_includes_untagged && r.untagged > 0 && (
            <tr className="fine"><td>Not tied to a source</td><td>{formatMoney(r.untagged)}</td><td colSpan={8} /></tr>
          )}
          <tr className="total">
            <td>Total</td>{showSpend && <td>{formatMoney(k.spend)}</td>}<td>{k.leads}</td><td>{k.appointments}</td><td>{formatPct(k.setRate)}</td>
            {showSpend && <><td>{formatMoney(k.cpl)}</td><td>{formatMoney(k.cpa)}</td></>}<td>{k.won}</td><td>{formatClose(k.won, closeBase(k))}</td><td>{formatMoney(k.sold)}</td>
          </tr>
        </>} />
        {showSpend && <p className="fine">Spend comes from the spend lines{data.actuals.size ? " (linked ad accounts use their real cost)" : ""}. A source with no line that month uses its stored figure.{r.estimated ? " Some months use a line's typed amount because ad history doesn't reach them yet." : ""} Click a column to sort.</p>}
        {!showSpend && <p className="fine">Click a column to sort.</p>}
        {r.rows.some((x) => closeUnknown(x.won, closeBase(x))) && <p className="fine">{NO_DATES}</p>}
      </section>
    );

    const rankingCard = ranked.length > 0 && (
      <section className="card">
        <h3>Source ranking</h3>
        <SortTable
          cols={[{ label: "#" }, { label: "Source", num: false }, { label: "Set %" }, ...(showSpend ? [{ label: "CPL" }, { label: "CPA" }] : []), { label: "Avg job" }, { label: "Score" }]}
          rows={ranked.map((x, i) => {
            const cells: [React.ReactNode, number | string | null][] = [
              [i + 1, i + 1], [<><span className="dot" style={{ background: colors.get(x.row.source.id) }} />{x.row.source.name}</>, x.row.source.name],
              [formatPct(x.setRate), x.setRate],
              ...(showSpend ? [
                [isFinite(x.cpl) ? formatMoney(x.cpl) : "—", isFinite(x.cpl) ? x.cpl : null],
                [isFinite(x.cpa) ? formatMoney(x.cpa) : "—", isFinite(x.cpa) ? x.cpa : null],
              ] as [React.ReactNode, number | null][] : []),
              [formatMoney(x.avgJob), x.avgJob], [Math.round(x.score * 100), x.score],
            ];
            return { key: x.row.source.id, cells: cells.map((c) => c[0]), values: cells.map((c) => c[1]) };
          })} />
        <p className="fine">Score out of 100: set rate {s.ranking_weights.set_rate}%, average job {s.ranking_weights.avg_job}%, CPL {s.ranking_weights.cpl}%, CPA {s.ranking_weights.cpa}%, each compared across the sources with leads or spend.{!showSpend ? " Costs are hidden but still count." : ""}</p>
      </section>
    );

    const salesTable = sales && (
      <section className="card">
        <h3>By salesperson</h3>
        <SortTable
          cols={[{ label: "Salesperson", num: false }, { label: "Appts run" }, { label: "Jobs won" }, { label: "Close %" }, { label: "Jobs sold ($)" }, { label: "Avg job value" }]}
          rows={sales.rows.map((x) => {
            const theirs = r.won.filter((w) => (w.rep?.trim() || "Unassigned").toLowerCase() === x.name.toLowerCase());
            const cells: [React.ReactNode, number | string | null][] = [
              [x.name === "Unassigned" ? <><b className="warn-text">Unassigned</b> <span className="fine">no sales rep in the CRM</span></> : x.name, x.name],
              [x.appointments, x.appointments],
              [x.won > 0 ? <WonJobs label={x.won} title={`Jobs won · ${x.name} · ${label}`} rows={theirs.map(wonRow)} total={wonTotal(theirs)} /> : 0, x.won],
              [x.won || x.appointments ? formatClose(x.won, x.appointments) : "—", num(x.closeRate, x.appointments > 0 && !closeUnknown(x.won, x.appointments))],
              [formatMoney(x.sold), x.sold], [dash(x.avgJob, x.won > 0, formatMoney), num(x.avgJob, x.won > 0)],
            ];
            return { key: x.name, cells: cells.map((c) => c[0]), values: cells.map((c) => c[1]) };
          })}
          foot={<tr className="total"><td>Total</td><td>{sales.totals.appointments}</td>
            <td><WonJobs label={sales.totals.won} title={`Jobs won · ${label}`} rows={r.won.map(wonRow)} total={wonTotal(r.won)} /></td>
            <td>{sales.totals.won || sales.totals.appointments ? formatClose(sales.totals.won, sales.totals.appointments) : "—"}</td>
            <td>{formatMoney(sales.totals.sold)}</td><td>{dash(sales.totals.sold / sales.totals.won, sales.totals.won > 0, formatMoney)}</td></tr>} />
        <p className="fine">Click a column to sort.</p>
        {sales.rows.some((x) => closeUnknown(x.won, x.appointments)) && <p className="fine">{NO_DATES}</p>}
      </section>
    );

    const charts = (
      <>
        <section className="card"><SourcePies leads={pies.leads} sold={pies.sold} /></section>
        {trendData.length > 1 && (
          <section className="card print-break">
            <h3>12-month trend</h3>
            <TrendChart data={trendData.map((t) => ({ label: t.label, leads: t.leads, spend: Math.round(t.spend * 100) / 100, cpa: Math.round(t.cpa * 100) / 100 }))} showSpend={showSpend} />
          </section>
        )}
      </>
    );

    return (
      <>
        <div className="print-only print-head">
          <h1>{client.name} — {VIEW_LABEL[view]} Performance Report</h1>
          <p>{label}{showSpend ? ` · CPL: ${mode === "ad_only" ? "Ad Spend Only" : "Blended"}` : ""}</p>
        </div>
        <div className="kpis">
          {cards.map((c) => (
            <div key={c.label} className="kpi"><span>{c.label}</span><strong>{c.value}</strong>{c.hint && <small>{c.hint}</small>}</div>
          ))}
        </div>
        {note?.trim() && <section className="card"><h4 className="label">Notes</h4><p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{note}</p></section>}
        <div className="report-grid">
          <div><DimTabs source={<>{sourceTable}{rankingCard}</>} sales={salesTable} /></div>
          <div>{charts}</div>
        </div>
        {yoy.length >= 2 && (
          <section className="card">
            <h3>Year over year</h3>
            <div className="scroll-x"><table className="num">
              <thead><tr><th>Year</th><th>Leads</th><th>Appts</th><th>Set %</th>{showSpend && <><th>Spend</th><th>CPL</th><th>CPA</th></>}<th>Jobs won</th><th>Jobs sold ($)</th></tr></thead>
              <tbody>{yoy.map((y) => (
                <tr key={y.year}><td>{y.year}</td><td>{y.leads}</td><td>{y.appointments}</td><td>{formatPct(y.setRate)}</td>
                  {showSpend && <><td>{formatMoney(y.spend)}</td><td>{formatMoney(y.cpl)}</td><td>{formatMoney(y.cpa)}</td></>}
                  <td>{y.won}</td><td>{formatMoney(y.sold)}</td></tr>
              ))}</tbody>
            </table></div>
          </section>
        )}
      </>
    );
  };

  // Warnings: sources that aren't counted, and possible split deals from the last sync.
  const counted = new Set(input.sources.filter((x) => x.counted).map((x) => x.id));
  const inPeriod = new Set(months);
  const skipped = new Map<string, number>();
  for (const l of input.leads) {
    if (counted.has(l.lead_source_id) || !inPeriod.has(monthOf(l.received_at, s))) continue;
    const name = data.sourcesAll.find((x) => x.id === l.lead_source_id)?.name ?? "Unknown";
    skipped.set(name, (skipped.get(name) ?? 0) + 1);
  }
  const splits = data.lastSync?.possible_splits ?? [];
  const synced = data.lastSync?.finished_at
    ? new Date(data.lastSync.finished_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: client.business_timezone, timeZoneName: "short" })
    : null;
  const years = Array.from(new Set(data.months.map((m) => Number(m.slice(0, 4))))).sort((a, b) => b - a);

  const picker = (
    <form className="row" method="get">
      <input type="hidden" name="tab" value={view} />
      {view === "monthly" ? (
        <AutoSelect key={months[0]} name="m" defaultValue={months[0]} aria-label="Month">
          {[...data.months].reverse().map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
        </AutoSelect>
      ) : (
        <>
          <AutoSelect key={`y${period.year}`} name="y" defaultValue={period.year} aria-label="Year">{years.map((y) => <option key={y} value={y}>{y}</option>)}</AutoSelect>
          {view === "quarterly" && <AutoSelect key={`q${period.quarter}`} name="q" defaultValue={period.quarter} aria-label="Quarter">{[1, 2, 3, 4].map((q) => <option key={q} value={q}>Q{q}</option>)}</AutoSelect>}
          {view === "bi_yearly" && <AutoSelect key={`h${period.half}`} name="h" defaultValue={period.half} aria-label="Half">{[1, 2].map((h) => <option key={h} value={h}>H{h}</option>)}</AutoSelect>}
        </>
      )}
      <noscript><button className="secondary">Show</button></noscript>
    </form>
  );

  const under = (
    <>
      <div className="fine no-print">
        {synced ? <>Synced automatically from JobTread · last synced {synced}</> : "Not synced from the CRM yet."}
        {staff && <> · <form action={syncCrmNow} style={{ display: "inline" }}><input type="hidden" name="slug" value={slug} /><button className="link">Sync now</button></form></>}
        {" · "}<Link href={`/c/${slug}/analytics/setup`}>Reporting setup</Link>
      </div>
      {skipped.size > 0 && (
        <p className="banner">Not counted in this period: {[...skipped].map(([n, c]) => `${n} (${c})`).join(", ")}. These sources aren&apos;t on the counted list. {staff ? <Link href={`/c/${slug}/analytics/setup#sources`}>Change the counted sources</Link> : ""}</p>
      )}
      {splits.length > 0 && (
        <p className="banner">Possible split deals (same address): {splits.slice(0, 6).map((g) => g.join(" + ")).join(" · ")}{splits.length > 6 ? ` and ${splits.length - 6} more` : ""}. {staff ? <Link href={`/c/${slug}/analytics/setup#groups`}>Group them, or mark them “not a group”</Link> : "Nothing changes until someone confirms them."}</p>
      )}
    </>
  );

  const save = setPreference.bind(null, slug);
  const initial = !financials || prefs.hide_spend ? "hide" : prefs.cpl_mode;

  return (
    <div className="report-wide">
      <SpendViews
        initial={initial}
        left={picker}
        under={under}
        save={save}
        printTitle={`${client.name.split(" ")[0]} ${label} ${VIEW_LABEL[view]} Performance Report`}
        views={financials
          ? { hide: version(false, prefs.cpl_mode), blended: version(true, "blended"), ad_only: version(true, "ad_only") }
          : { hide: version(false, "blended") }}
      />

      {staff && view === "monthly" && (
        <details className="card no-print">
          <summary><b>Edit month</b> <span className="fine">notes and spend overrides for {label}</span></summary>
          <form action={saveMonth} className="grid-form" style={{ marginTop: 12 }}>
            <input type="hidden" name="slug" value={slug} /><input type="hidden" name="month" value={months[0]} /><input type="hidden" name="back" value={back} />
            <label>Notes<textarea name="notes" rows={4} defaultValue={note ?? ""} maxLength={4000} /></label>
            {financials && (
              <>
                <p className="fine">Spend override: replaces that source&apos;s spend lines for this month only. Leave empty to use the lines.</p>
                <table className="num"><tbody>{input.sources.filter((x) => x.counted).map((x) => {
                  const o = data.overrides.find((v) => v.lead_source_id === x.id && v.month.slice(0, 7) === months[0]);
                  return <tr key={x.id}><td>{x.name}</td><td><input name={`ov_${x.id}`} defaultValue={o ? String(o.amount) : ""} placeholder="—" inputMode="decimal" style={{ width: 120 }} /></td></tr>;
                })}</tbody></table>
              </>
            )}
            <div><button>Save month</button></div>
          </form>
        </details>
      )}
    </div>
  );
}
