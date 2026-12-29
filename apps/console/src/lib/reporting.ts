/**
 * Reporting views math (ADR 0009). Pure functions only: no database, no React, so the same code
 * runs in pages, the parity script and the unit tests. Pages only display what this returns.
 *
 * Old-dashboard behaviors are playbook settings (`ReportSettings`), never client checks.
 */

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

export type RLead = {
  id: string;
  received_at: string;
  lead_source_id: string;
  status: string;
  job_value: number | string | null;
  appointment_at?: string | null;
  contact_name?: string | null;
  external_source?: string | null;
  external_id?: string | null;
  crm_number?: string | null;
  sales_rep?: string | null;
  appointment_set_at?: string | null;
  first_estimate_sent_on?: string | null;
  first_signed_at?: string | null;
  first_signed_value?: number | string | null;
  child_signings?: { at: string; value: number }[] | null;
};

export type RSource = { id: string; name: string; counted: boolean; sort_order: number; active?: boolean; color?: string | null };

export type RankingWeights = { set_rate: number; avg_job: number; cpl: number; cpa: number };

export type ReportSettings = {
  tz: string;
  appointment_rule: "stage_or_field" | "field_only";
  close_rate_basis: "leads" | "appointments";
  spam_counts: boolean;
  month_boundary: "business_tz" | "utc";
  reporting_starts_on: string | null; // YYYY-MM-DD
  week_starts_on: 0 | 1;
  ranking_weights: RankingWeights;
  spend_total_includes_untagged: boolean;
  weekly_highlight_source: string | null;
};

export const DEFAULT_WEIGHTS: RankingWeights = { set_rate: 30, avg_job: 30, cpl: 20, cpa: 20 };

export type SpendCategory = "ad_spend" | "management" | "subscription" | "commercial_campaigns" | "print_marketing";

export type SpendLine = {
  id: string; name: string; category: SpendCategory; amount: number;
  frequency: "monthly" | "annually"; annual_display: "spread" | "lump";
  start_date: string; end_date: string | null;
  source_ids: string[];
  /** true when the line takes its amount from connected ad accounts */
  linked: boolean;
};

/** One month's figure for one source: imported ("stored") or typed in Edit Month ("override"). */
export type MonthSpend = { month: string; lead_source_id: string; kind: "stored" | "override"; amount: number };

/** Actual ad-account cost per linked line and month ("YYYY-MM"), only for months with synced history. */
export type AdActuals = Map<string, Map<string, number>>;

export type CplMode = "blended" | "ad_only";

export type SpendOptions = {
  mode: CplMode;
  /** "actual" uses ad-account cost where synced; "typed" ignores it (the parity check uses typed). */
  amounts: "actual" | "typed";
  actuals?: AdActuals;
};

// ---------------------------------------------------------------------------------------------
// Small math (same definitions as the old dashboard)
// ---------------------------------------------------------------------------------------------

const ratio = (a: number, b: number) => (b > 0 ? a / b : 0);
export const setRate = (leads: number, appts: number) => ratio(appts, leads);
export const cpl = (spend: number, leads: number) => ratio(spend, leads);
export const cpa = (spend: number, appts: number) => ratio(spend, appts);
export const avgJob = (sold: number, won: number) => ratio(sold, won);
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** $1,234 at a thousand or more, $12.34 below. */
export function formatMoney(n: number): string {
  if (!isFinite(n) || n === 0) return "$0";
  if (Math.abs(n) >= 1000) return `${n < 0 ? "-" : ""}$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
}
export const formatPct = (f: number) => (isFinite(f) ? `${(f * 100).toFixed(1)}%` : "0%");
/**
 * More wins than appointments means some won jobs have no appointment date in the CRM. Any close
 * rate would be wrong (200%, or 0% with no appointments at all), so screens show a dash instead.
 */
export const closeUnknown = (won: number, base: number) => won > base;
export const formatClose = (won: number, base: number) => (closeUnknown(won, base) ? "—" : formatPct(ratio(won, base)));
export const formatInt = (n: number) => Math.round(n).toLocaleString("en-US");

// ---------------------------------------------------------------------------------------------
// Dates: month keys "YYYY-MM", day keys "YYYY-MM-DD"
// ---------------------------------------------------------------------------------------------

const dayFmt = new Map<string, Intl.DateTimeFormat>();
/** The calendar day an instant falls on in a time zone ("UTC" allowed). */
export function dayIn(iso: string, tz: string): string {
  let f = dayFmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFmt.set(tz, f);
  }
  return f.format(new Date(iso));
}

export const monthTz = (s: ReportSettings) => (s.month_boundary === "utc" ? "UTC" : s.tz);
export const monthOf = (iso: string, s: ReportSettings) => dayIn(iso, monthTz(s)).slice(0, 7);

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

export function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

export function addDays(day: string, n: number): string {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekStartOf(day: string, weekStartsOn: 0 | 1): string {
  const dow = new Date(day + "T00:00:00Z").getUTCDay();
  return addDays(day, -((dow - weekStartsOn + 7) % 7));
}

export type ViewType = "monthly" | "quarterly" | "bi_yearly" | "yearly";
export type Period = { view: ViewType; year: number; month?: number; quarter?: number; half?: number };

/** The months a period covers, in order. */
export function periodMonths(p: Period): string[] {
  const y = p.year;
  const pad = (m: number) => `${y}-${String(m).padStart(2, "0")}`;
  if (p.view === "monthly") return [pad(p.month ?? 1)];
  if (p.view === "quarterly") { const q = p.quarter ?? 1; return [1, 2, 3].map((i) => pad((q - 1) * 3 + i)); }
  if (p.view === "bi_yearly") { const h = p.half ?? 1; return [1, 2, 3, 4, 5, 6].map((i) => pad((h - 1) * 6 + i)); }
  return Array.from({ length: 12 }, (_, i) => pad(i + 1));
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (month: string) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

export function periodLabel(p: Period): string {
  if (p.view === "monthly") return monthName(periodMonths(p)[0]);
  if (p.view === "quarterly") return `Q${p.quarter ?? 1} ${p.year}`;
  if (p.view === "bi_yearly") return `H${p.half ?? 1} ${p.year}`;
  return String(p.year);
}

// ---------------------------------------------------------------------------------------------
// Which leads count (settings 1, 3, 4, 7)
// ---------------------------------------------------------------------------------------------

const REACHED = new Set(["booked", "quoted", "won"]);

export function isAppointment(l: RLead, s: ReportSettings): boolean {
  const field = !!(l.appointment_set_at || l.appointment_at);
  return s.appointment_rule === "field_only" ? field : field || REACHED.has(l.status);
}

export const isWon = (l: RLead) => l.status === "won";
export const valueOf = (l: RLead) => Number(l.job_value ?? 0) || 0;

/** Leads the views count: counted sources only, spam per setting, nothing before the reporting start. */
export function countedLeads(leads: RLead[], sources: RSource[], s: ReportSettings): RLead[] {
  const ok = new Set(sources.filter((x) => x.counted).map((x) => x.id));
  return leads.filter((l) =>
    ok.has(l.lead_source_id)
    && (s.spam_counts || l.status !== "spam")
    && (!s.reporting_starts_on || dayIn(l.received_at, monthTz(s)) >= s.reporting_starts_on));
}

/** The counting rules from a client_playbook row (missing columns fall back to the defaults). */
export function reportSettings(playbook: object | null | undefined, tz: string): ReportSettings {
  const p = (playbook ?? {}) as Record<string, unknown>;
  return {
    tz,
    appointment_rule: p.appointment_rule === "field_only" ? "field_only" : "stage_or_field",
    close_rate_basis: p.close_rate_basis === "appointments" ? "appointments" : "leads",
    spam_counts: p.spam_counts === true,
    month_boundary: p.month_boundary === "utc" ? "utc" : "business_tz",
    reporting_starts_on: (p.reporting_starts_on as string | null) ?? null,
    week_starts_on: p.week_starts_on === 1 ? 1 : 0,
    ranking_weights: { ...DEFAULT_WEIGHTS, ...((p.ranking_weights as object | null) ?? {}) },
    spend_total_includes_untagged: p.spend_total_includes_untagged !== false,
    weekly_highlight_source: (p.weekly_highlight_source as string | null) ?? null,
  };
}

export type Summary = {
  leads: number; appointments: number; won: number; revenue: number;
  /** null when there is nothing to divide by */
  closeRate: number | null; setRate: number | null;
};

/**
 * Lead totals for any set of leads, by the same rules as the period reports (ADR 0010).
 * The database's app.counted_leads() mirrors these rules; tests/fixtures/lead_counting.json holds
 * both to the same answers.
 */
export function summarize(leads: RLead[], sources: RSource[], s: ReportSettings): Summary {
  const counted = countedLeads(leads, sources, s);
  const won = counted.filter(isWon);
  const appointments = counted.filter((l) => isAppointment(l, s)).length;
  const base = s.close_rate_basis === "appointments" ? appointments : counted.length;
  return {
    leads: counted.length, appointments, won: won.length,
    revenue: won.reduce((a, l) => a + valueOf(l), 0),
    closeRate: base > 0 ? won.length / base : null,
    setRate: counted.length > 0 ? appointments / counted.length : null,
  };
}

// ---- goals: progress inside the current month, quarter or year ----
function zonedMidnight(y: number, m: number, d: number, tz: string): Date {
  // Find the UTC instant that is 00:00 on y-m-d in tz (handles daylight saving).
  let t = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23",
    }).formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    t -= shown - Date.UTC(y, m - 1, d);
  }
  return new Date(t);
}

export function periodRange(period: "month" | "quarter" | "year", tz: string, now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric" })
    .formatToParts(now).map((x) => [x.type, Number(x.value)]));
  const y = p.year, m = p.month;
  const startMonth = period === "month" ? m : period === "quarter" ? Math.floor((m - 1) / 3) * 3 + 1 : 1;
  const endM = startMonth + (period === "month" ? 1 : period === "quarter" ? 3 : 12);
  const start = zonedMidnight(y, startMonth, 1, tz);
  const end = zonedMidnight(endM > 12 ? y + 1 : y, endM > 12 ? endM - 12 : endM, 1, tz);
  const label = period === "month"
    ? start.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: tz })
    : period === "quarter" ? `Q${Math.ceil(startMonth / 3)} ${y}` : String(y);
  return { start, end, label, elapsed: Math.min(1, (now.getTime() - start.getTime()) / (end.getTime() - start.getTime())) };
}

export type GoalRule = {
  metric: string; period: "month" | "quarter" | "year"; target: number;
  channel?: string | null; lead_source_id?: string | null;
};

/** Progress on one goal. Uses the client's month boundary, so a monthly goal matches the monthly card. */
export function goalProgress(
  goal: GoalRule, leads: RLead[], sources: (RSource & { channel?: string })[], s: ReportSettings, now = new Date(),
) {
  const r = periodRange(goal.period, monthTz(s), now);
  const inScope = sources.filter((x) =>
    goal.lead_source_id ? x.id === goal.lead_source_id : goal.channel ? x.channel === goal.channel : true);
  const t = summarize(leads.filter((l) => {
    const at = Date.parse(l.received_at);
    return at >= r.start.getTime() && at < r.end.getTime();
  }), inScope, s);
  const actual = goal.metric === "close_rate" ? (t.closeRate ?? 0) * 100
    : goal.metric === "revenue" ? t.revenue
    : goal.metric === "appointments" ? t.appointments
    : goal.metric === "won" ? t.won : t.leads;
  const base = s.close_rate_basis === "appointments" ? t.appointments : t.leads;
  const unknown = goal.metric === "close_rate" && closeUnknown(t.won, base);
  return { ...r, actual, unknown, pct: goal.target > 0 && !unknown ? actual / goal.target : 0 };
}

/** Leads grouped by month key (setting 5). */
export function leadsByMonth(leads: RLead[], s: ReportSettings): Map<string, RLead[]> {
  const out = new Map<string, RLead[]>();
  for (const l of leads) {
    const m = monthOf(l.received_at, s);
    const list = out.get(m);
    if (list) list.push(l); else out.set(m, [l]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Spend
// ---------------------------------------------------------------------------------------------

/** A line's amount for one month, before splitting across its sources (old computeMonthlyImpact). */
export function lineMonthAmount(line: SpendLine, month: string, opt?: SpendOptions): { amount: number; estimate: boolean } {
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
  const monthStart = `${month}-01`;
  const monthEnd = addDays(`${addMonths(month, 1)}-01`, -1);
  if (monthEnd < line.start_date) return { amount: 0, estimate: false };
  if (line.end_date && monthStart > line.end_date) return { amount: 0, estimate: false };
  if (line.linked && opt?.amounts === "actual") {
    const actual = opt.actuals?.get(line.id)?.get(month);
    if (actual != null) return { amount: actual, estimate: false };
  }
  const amount = Number(line.amount) || 0;
  const typed = line.frequency === "monthly" ? amount
    : line.annual_display === "spread" ? amount / 12
    : Number(line.start_date.slice(5, 7)) === m ? amount : 0;
  void y;
  return { amount: typed, estimate: line.linked && opt?.amounts === "actual" && typed > 0 };
}

export type SpendResult = {
  /** Spend per source for the months: tagged lines (or an override) replace the stored figure. */
  bySource: Map<string, number>;
  /** Lines with no source tag. */
  untagged: number;
  /** Some linked line used its typed amount because ad history doesn't reach that month. */
  estimated: boolean;
};

/**
 * Spend per source over a set of months (ADR 0009 "Spend").
 * - Lines tagged to several sources split evenly.
 * - A source with tagged spend in the range uses it; otherwise its stored figures.
 * - An override for (month, source) replaces that month's line spend for that source.
 * - Ad Spend Only keeps ad-spend lines only; overrides always count.
 */
export function spendBySource(
  lines: SpendLine[], monthSpend: MonthSpend[], months: string[], sources: RSource[], opt: SpendOptions,
): SpendResult {
  const use = opt.mode === "ad_only" ? lines.filter((l) => l.category === "ad_spend") : lines;
  const inRange = new Set(months);
  const tagged = new Map<string, number>();
  let untagged = 0, estimated = false;
  const overrides = new Map<string, number>(); // `${month}|${source}`
  const stored = new Map<string, number>();
  for (const r of monthSpend) {
    const m = r.month.slice(0, 7);
    if (!inRange.has(m)) continue;
    if (r.kind === "override") overrides.set(`${m}|${r.lead_source_id}`, Number(r.amount) || 0);
    else stored.set(r.lead_source_id, (stored.get(r.lead_source_id) ?? 0) + (Number(r.amount) || 0));
  }
  for (const m of months) {
    const month = new Map<string, number>();
    for (const line of use) {
      const { amount, estimate } = lineMonthAmount(line, m, opt);
      if (amount <= 0) continue;
      if (estimate) estimated = true;
      if (line.source_ids.length === 0) { untagged += amount; continue; }
      const per = amount / line.source_ids.length;
      for (const id of line.source_ids) month.set(id, (month.get(id) ?? 0) + per);
    }
    for (const src of sources) {
      const o = overrides.get(`${m}|${src.id}`);
      if (o != null) month.set(src.id, o);
    }
    for (const [id, v] of month) tagged.set(id, (tagged.get(id) ?? 0) + v);
  }
  const bySource = new Map<string, number>();
  for (const src of sources) bySource.set(src.id, tagged.get(src.id) ?? stored.get(src.id) ?? 0);
  return { bySource, untagged, estimated };
}

// ---------------------------------------------------------------------------------------------
// Period report: KPI cards, source table, won jobs
// ---------------------------------------------------------------------------------------------

export type SourceRow = {
  source: RSource; spend: number; leads: number; appointments: number; won: number; sold: number;
};

export type Kpis = {
  spend: number; leads: number; appointments: number; setRate: number; closeRate: number;
  cpl: number; cpa: number; won: number; sold: number; avgJob: number;
};

export type WonJob = {
  lead_id: string; external_id: string | null; number: string | null; customer: string | null;
  source: string; rep: string | null; sold: number; month: string;
  group?: { name: string; units: number };
};

export type JobGroupInfo = { parent_job_id: string; name: string | null; units: number };

export type PeriodReport = {
  months: string[];
  rows: SourceRow[];
  kpis: Kpis;
  untagged: number;
  estimated: boolean;
  won: WonJob[];
};

export function kpisOf(t: { spend: number; leads: number; appointments: number; won: number; sold: number }, s: ReportSettings): Kpis {
  const base = s.close_rate_basis === "appointments" ? t.appointments : t.leads;
  return {
    ...t,
    setRate: setRate(t.leads, t.appointments),
    closeRate: ratio(t.won, base),
    cpl: cpl(t.spend, t.leads),
    cpa: cpa(t.spend, t.appointments),
    avgJob: avgJob(t.sold, t.won),
  };
}

export type ReportInput = {
  leads: RLead[]; // all stored leads for the client
  sources: RSource[];
  settings: ReportSettings;
  lines: SpendLine[];
  monthSpend: MonthSpend[];
  groups?: JobGroupInfo[];
};

export function periodReport(input: ReportInput, months: string[], opt: SpendOptions): PeriodReport {
  const { sources, settings: s } = input;
  const inRange = new Set(months);
  const counted = countedLeads(input.leads, sources, s).filter((l) => inRange.has(monthOf(l.received_at, s)));
  const spend = spendBySource(input.lines, input.monthSpend, months, sources, opt);
  const byId = new Map<string, SourceRow>();
  for (const src of [...sources].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))) {
    if (!src.counted) continue;
    byId.set(src.id, { source: src, spend: spend.bySource.get(src.id) ?? 0, leads: 0, appointments: 0, won: 0, sold: 0 });
  }
  const groupByParent = new Map((input.groups ?? []).map((g) => [g.parent_job_id, g]));
  const won: WonJob[] = [];
  for (const l of counted) {
    const row = byId.get(l.lead_source_id);
    if (!row) continue;
    row.leads++;
    if (isAppointment(l, s)) row.appointments++;
    if (isWon(l)) {
      row.won++;
      row.sold += valueOf(l);
      const g = l.external_id ? groupByParent.get(l.external_id) : undefined;
      won.push({
        lead_id: l.id, external_id: l.external_id ?? null, number: l.crm_number ?? null,
        customer: l.contact_name ?? null, source: row.source.name, rep: l.sales_rep ?? null,
        sold: round2(valueOf(l)), month: monthOf(l.received_at, s),
        ...(g ? { group: { name: g.name ?? "", units: g.units } } : {}),
      });
    }
  }
  won.sort((a, b) => b.sold - a.sold);
  const rows = [...byId.values()];
  const t = rows.reduce((a, r) => ({
    spend: a.spend + r.spend, leads: a.leads + r.leads, appointments: a.appointments + r.appointments,
    won: a.won + r.won, sold: a.sold + r.sold,
  }), { spend: 0, leads: 0, appointments: 0, won: 0, sold: 0 });
  if (s.spend_total_includes_untagged) t.spend += spend.untagged;
  return { months, rows, kpis: kpisOf(t, s), untagged: spend.untagged, estimated: spend.estimated, won };
}

// ---------------------------------------------------------------------------------------------
// Salespeople
// ---------------------------------------------------------------------------------------------

export const UNASSIGNED = "Unassigned";

export type SalesRow = { name: string; active: boolean; appointments: number; won: number; sold: number; closeRate: number; avgJob: number };

/**
 * Per rep, over the same counted leads as the cards (ADR 0009 rule 8), so the table adds up.
 * A lead with no rep goes to "Unassigned", shown only when it has something.
 */
export function salesReport(
  input: Pick<ReportInput, "leads" | "sources" | "settings">, months: string[],
  people: { name: string; active: boolean; sort_order?: number }[],
): { rows: SalesRow[]; totals: { appointments: number; won: number; sold: number } } {
  const s = input.settings;
  const inRange = new Set(months);
  const counted = countedLeads(input.leads, input.sources, s).filter((l) => inRange.has(monthOf(l.received_at, s)));
  const key = (n: string) => n.trim().toLowerCase();
  const rows = new Map<string, SalesRow & { order: number }>();
  people.forEach((p, i) => {
    if (key(p.name) === key(UNASSIGNED)) return;
    rows.set(key(p.name), { name: p.name, active: p.active, appointments: 0, won: 0, sold: 0, closeRate: 0, avgJob: 0, order: p.sort_order ?? i });
  });
  const un = { name: UNASSIGNED, active: true, appointments: 0, won: 0, sold: 0, closeRate: 0, avgJob: 0, order: Number.MAX_SAFE_INTEGER };
  for (const l of counted) {
    const rep = l.sales_rep?.trim();
    let r = rep ? rows.get(key(rep)) : un;
    if (!r && rep) { r = { name: rep, active: true, appointments: 0, won: 0, sold: 0, closeRate: 0, avgJob: 0, order: rows.size + 1000 }; rows.set(key(rep), r); }
    if (!r) continue;
    if (isAppointment(l, s)) r.appointments++;
    if (isWon(l)) { r.won++; r.sold += valueOf(l); }
  }
  const list = [...rows.values()].filter((r) => r.active || r.appointments || r.won);
  if (un.appointments || un.won) list.push(un);
  list.sort((a, b) => a.order - b.order);
  for (const r of list) { r.closeRate = ratio(r.won, r.appointments); r.avgJob = avgJob(r.sold, r.won); }
  const totals = list.reduce((a, r) => ({ appointments: a.appointments + r.appointments, won: a.won + r.won, sold: a.sold + r.sold }),
    { appointments: 0, won: 0, sold: 0 });
  return { rows: list.map(({ order: _o, ...r }) => r), totals };
}

// ---------------------------------------------------------------------------------------------
// Source ranking
// ---------------------------------------------------------------------------------------------

export type Ranked = { row: SourceRow; setRate: number; cpl: number; cpa: number; avgJob: number; score: number };

/** Weighted min-max score over sources with leads or spend (ADR 0009 "Source ranking"). */
export function rankSources(rows: SourceRow[], w: RankingWeights = DEFAULT_WEIGHTS): Ranked[] {
  const active = rows.filter((r) => r.leads > 0 || r.spend > 0);
  if (active.length === 0) return [];
  const m = active.map((r) => ({
    row: r,
    setRate: setRate(r.leads, r.appointments),
    cpl: r.leads > 0 ? r.spend / r.leads : Infinity,
    cpa: r.appointments > 0 ? r.spend / r.appointments : Infinity,
    avgJob: avgJob(r.sold, r.won),
  }));
  const norm = (vals: number[], higherBetter: boolean) => {
    const finite = vals.filter(isFinite);
    if (finite.length === 0) return vals.map(() => 0);
    const min = Math.min(...finite), max = Math.max(...finite);
    return vals.map((v) => !isFinite(v) ? 0 : max === min ? 1 : higherBetter ? (v - min) / (max - min) : 1 - (v - min) / (max - min));
  };
  const total = w.set_rate + w.avg_job + w.cpl + w.cpa || 1;
  const sr = norm(m.map((x) => x.setRate), true), c1 = norm(m.map((x) => x.cpl), false);
  const c2 = norm(m.map((x) => x.cpa), false), aj = norm(m.map((x) => x.avgJob), true);
  return m.map((x, i) => ({
    ...x,
    score: (sr[i] * w.set_rate + c1[i] * w.cpl + c2[i] * w.cpa + aj[i] * w.avg_job) / total,
  })).sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------------------------
// Trend and year over year (both use the table's spend: ADR 0009 answer A)
// ---------------------------------------------------------------------------------------------

export type TrendPoint = { month: string; label: string } & Kpis;

/** One point per month, the last `count` months ending at `endMonth`, never before the reporting start. */
export function trend(input: ReportInput, endMonth: string, opt: SpendOptions, count = 12): TrendPoint[] {
  let from = addMonths(endMonth, -(count - 1));
  const start = input.settings.reporting_starts_on?.slice(0, 7);
  if (start && from < start) from = start;
  if (from > endMonth) return [];
  return monthRange(from, endMonth).map((m) => {
    const r = periodReport(input, [m], opt);
    return { month: m, label: `${MONTH_NAMES[Number(m.slice(5, 7)) - 1].slice(0, 3)} ${m.slice(2, 4)}`, ...r.kpis };
  });
}

export type YearRow = { year: number } & Kpis;

/** Totals per calendar year that has data. The views show it only with two or more years. */
export function yearOverYear(input: ReportInput, opt: SpendOptions, upToMonth: string): YearRow[] {
  const counted = countedLeads(input.leads, input.sources, input.settings);
  const years = new Set<number>();
  for (const l of counted) years.add(Number(monthOf(l.received_at, input.settings).slice(0, 4)));
  for (const r of input.monthSpend) years.add(Number(r.month.slice(0, 4)));
  const start = input.settings.reporting_starts_on?.slice(0, 4);
  return [...years].filter((y) => (!start || y >= Number(start)) && y <= Number(upToMonth.slice(0, 4)))
    .sort((a, b) => a - b)
    .map((y) => {
      const months = periodMonths({ view: "yearly", year: y }).filter((m) => m <= upToMonth);
      return { year: y, ...periodReport(input, months, opt).kpis };
    });
}

// ---------------------------------------------------------------------------------------------
// Weekly (activity dates, client time zone; ADR 0009 "Weekly rules")
// ---------------------------------------------------------------------------------------------

export type WeekRow = {
  start: string; end: string;
  leadsBySource: Map<string, number>;
  leads: number;
  highlight: number;
  scheduled: number;
  sent: number;
  signed: number;
  signedValue: number;
};

/** The last `count` completed weeks, oldest first. */
export function weeklyReport(
  input: Pick<ReportInput, "leads" | "sources" | "settings">, now: Date, count = 24,
): WeekRow[] {
  const s = input.settings;
  const today = dayIn(now.toISOString(), s.tz);
  const current = weekStartOf(today, s.week_starts_on);
  const starts = Array.from({ length: count }, (_, i) => addDays(current, -7 * (count - i)));
  const rows = new Map<string, WeekRow>(starts.map((st) => [st, {
    start: st, end: addDays(st, 6), leadsBySource: new Map(), leads: 0, highlight: 0,
    scheduled: 0, sent: 0, signed: 0, signedValue: 0,
  }]));
  const week = (day: string) => rows.get(weekStartOf(day, s.week_starts_on));
  const atWeek = (iso: string) => week(dayIn(iso, s.tz));
  const counted = new Set(input.sources.filter((x) => x.counted).map((x) => x.id));
  for (const l of input.leads) {
    const w = atWeek(l.received_at);
    if (w && counted.has(l.lead_source_id) && (s.spam_counts || l.status !== "spam")) {
      w.leads++;
      w.leadsBySource.set(l.lead_source_id, (w.leadsBySource.get(l.lead_source_id) ?? 0) + 1);
      if (s.weekly_highlight_source && l.lead_source_id === s.weekly_highlight_source) w.highlight++;
    }
    if (l.appointment_set_at) { const x = atWeek(l.appointment_set_at); if (x) x.scheduled++; }
    if (l.first_estimate_sent_on) { const x = week(l.first_estimate_sent_on.slice(0, 10)); if (x) x.sent++; }
    if (l.first_signed_at) {
      const x = atWeek(l.first_signed_at);
      if (x) { x.signed++; x.signedValue += Number(l.first_signed_value ?? 0) || 0; }
    }
    for (const c of l.child_signings ?? []) {
      const x = c?.at ? atWeek(c.at) : undefined;
      if (x) x.signedValue += Number(c.value) || 0;
    }
  }
  const out = [...rows.values()];
  for (const r of out) r.signedValue = round2(r.signedValue);
  return out;
}

/** The weekly view's four stat cards. */
export function weeklyStats(weeks: WeekRow[], sources: RSource[]) {
  const tracked = weeks.length;
  const total = weeks.reduce((a, w) => a + w.leads, 0);
  const last4 = weeks.slice(-4);
  const bySource = new Map<string, number>();
  for (const w of weeks) for (const [id, n] of w.leadsBySource) bySource.set(id, (bySource.get(id) ?? 0) + n);
  let top: { name: string; leads: number } | null = null;
  for (const src of sources) {
    const n = bySource.get(src.id) ?? 0;
    if (n > 0 && (!top || n > top.leads)) top = { name: src.name, leads: n };
  }
  return {
    tracked,
    avgPerWeek: tracked ? total / tracked : 0,
    last4Avg: last4.length ? last4.reduce((a, w) => a + w.leads, 0) / last4.length : 0,
    top,
  };
}

/** Source colors for charts and table dots (shared by server and browser code). */
export const PALETTE = ["#1f5eff", "#e07a1f", "#1e7a3c", "#b42318", "#7a4ddb", "#0f8a8a", "#c2418f", "#6b6b66", "#a15c00", "#3d8bfd", "#5c7c2a", "#8c5a3c", "#4b5563", "#d4a017", "#2f4858"];

/** Each counted source's color: its own setting, else the next palette color (stable by list order). */
export function sourceColors(sources: RSource[]): Map<string, string> {
  return new Map(sources.filter((x) => x.counted).map((x, i) => [x.id, x.color || PALETTE[i % PALETTE.length]]));
}
