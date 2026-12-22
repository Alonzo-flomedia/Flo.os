import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_WEIGHTS, addDays, addMonths, monthOf,
  type AdActuals, type CplMode, type JobGroupInfo, type MonthSpend, type RLead, type ReportInput,
  type ReportSettings, type RSource, type SpendLine,
} from "./reporting";

/**
 * Everything the reporting views need for one client, read with the signed-in user's session.
 * RLS decides what comes back: without the financials permission the spend tables return nothing,
 * so spend can't leak through this page either.
 */
export type ReportData = {
  input: ReportInput;
  sourcesAll: (RSource & { active: boolean })[];
  people: { id: string; name: string; active: boolean; sort_order: number }[];
  financials: boolean;
  prefs: { hide_spend: boolean; cpl_mode: CplMode };
  notes: Map<string, string>;
  overrides: MonthSpend[];
  actuals: AdActuals;
  lastSync: { finished_at: string | null; status: string; possible_splits: string[][] } | null;
  repReporting: boolean;
  /** Months that have anything to show, oldest first ("YYYY-MM"). */
  months: string[];
};

const LEAD_COLS = "id, received_at, lead_source_id, status, job_value, appointment_at, contact_name, external_source, external_id, "
  + "crm_number, sales_rep, appointment_set_at, first_estimate_sent_on, first_signed_at, first_signed_value, child_signings";

async function allLeads(supabase: SupabaseClient, clientId: string): Promise<RLead[]> {
  const out: RLead[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("leads").select(LEAD_COLS).eq("client_id", clientId)
      .order("received_at").range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as unknown as RLead[]));
    if (!data || data.length < 1000) return out;
  }
}

export async function loadReportData(
  supabase: SupabaseClient, client: { id: string; business_timezone: string },
): Promise<ReportData> {
  const id = client.id;
  const { data: fin } = await supabase.rpc("my_financials", { p_client: id });
  const financials = fin === true;
  const [leads, src, pb, crm, ppl, notes, groups, prefs, sync] = await Promise.all([
    allLeads(supabase, id),
    supabase.from("lead_sources").select("id, name, counted, sort_order, active, color").eq("client_id", id).order("sort_order").order("name"),
    supabase.from("client_playbook").select("*").eq("client_id", id).maybeSingle(),
    supabase.from("crm_settings").select("sales_rep_field").eq("client_id", id).maybeSingle(),
    supabase.from("salespeople").select("id, name, active, sort_order").eq("client_id", id).order("sort_order").order("name"),
    supabase.from("month_notes").select("month, notes").eq("client_id", id),
    supabase.from("crm_job_groups").select("parent_job_id, name, child_job_ids").eq("client_id", id).eq("active", true).eq("decision", "group"),
    supabase.from("user_preferences").select("hide_spend, cpl_mode").maybeSingle(),
    supabase.rpc("crm_last_sync", { p_client: id }),
  ]);
  const p = (pb.data ?? {}) as Record<string, unknown>;
  const settings: ReportSettings = {
    tz: client.business_timezone,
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
  const sourcesAll = ((src.data ?? []) as (RSource & { active: boolean })[]);

  // Spend: RLS returns nothing without the financials permission, so these stay empty.
  let lines: SpendLine[] = [];
  let monthSpend: MonthSpend[] = [];
  const actuals: AdActuals = new Map();
  if (financials) {
    const [l, tags, accts, ms, hist] = await Promise.all([
      supabase.from("spend_lines").select("id, name, category, amount, frequency, annual_display, start_date, end_date").eq("client_id", id).order("name"),
      supabase.from("spend_line_sources").select("spend_line_id, lead_source_id").eq("client_id", id),
      supabase.from("spend_line_accounts").select("spend_line_id, connection_id").eq("client_id", id),
      supabase.from("source_month_spend").select("month, lead_source_id, kind, amount").eq("client_id", id),
      supabase.rpc("ad_history_start", { p_client: id }),
    ]);
    const tagMap = new Map<string, string[]>();
    for (const t of (tags.data ?? []) as { spend_line_id: string; lead_source_id: string }[]) {
      tagMap.set(t.spend_line_id, [...(tagMap.get(t.spend_line_id) ?? []), t.lead_source_id]);
    }
    const acctMap = new Map<string, string[]>();
    for (const a of (accts.data ?? []) as { spend_line_id: string; connection_id: string }[]) {
      acctMap.set(a.spend_line_id, [...(acctMap.get(a.spend_line_id) ?? []), a.connection_id]);
    }
    lines = ((l.data ?? []) as Omit<SpendLine, "source_ids" | "linked">[]).map((x) => ({
      ...x, amount: Number(x.amount), source_ids: tagMap.get(x.id) ?? [], linked: acctMap.has(x.id),
    }));
    monthSpend = ((ms.data ?? []) as MonthSpend[]).map((r) => ({ ...r, amount: Number(r.amount) }));

    // Real ad spend: a month counts only when every linked account has history from its first day.
    const firstDay = new Map(((hist.data ?? []) as { connection_id: string; first_day: string }[]).map((h) => [h.connection_id, h.first_day]));
    if (acctMap.size && firstDay.size) {
      const from = [...firstDay.values()].sort()[0];
      const { data: cost } = await supabase.rpc("ad_spend_by_month", { p_client: id, p_from: from, p_to: addDays(new Date().toISOString().slice(0, 10), 1) });
      for (const r of (cost ?? []) as { spend_line_id: string; month: string; cost: number }[]) {
        const month = String(r.month).slice(0, 7);
        const covered = (acctMap.get(r.spend_line_id) ?? []).every((c) => firstDay.has(c) && firstDay.get(c)! <= `${month}-01`);
        if (!covered) continue;
        const m = actuals.get(r.spend_line_id) ?? new Map<string, number>();
        m.set(month, (m.get(month) ?? 0) + Number(r.cost));
        actuals.set(r.spend_line_id, m);
      }
    }
  }

  const groupInfo: JobGroupInfo[] = ((groups.data ?? []) as { parent_job_id: string; name: string; child_job_ids: string[] }[])
    .map((g) => ({ parent_job_id: g.parent_job_id, name: g.name, units: g.child_job_ids?.length ?? 0 }));
  const input: ReportInput = { leads, sources: sourcesAll, settings, lines, monthSpend, groups: groupInfo };

  const s = (sync.data ?? [])[0] as { finished_at: string | null; status: string; report: { possible_splits?: string[][] } } | undefined;
  const pr = prefs.data as { hide_spend: boolean; cpl_mode: CplMode } | null;

  // Months with data: from the reporting start (or the first lead) to this month.
  const now = monthOf(new Date().toISOString(), settings);
  const firstLead = leads.length ? monthOf(leads[0].received_at, settings) : now;
  let first = settings.reporting_starts_on ? settings.reporting_starts_on.slice(0, 7) : firstLead;
  if (first > now) first = now;
  const months: string[] = [];
  for (let m = first; m <= now; m = addMonths(m, 1)) months.push(m);

  return {
    input, sourcesAll,
    people: ((ppl.data ?? []) as ReportData["people"]),
    financials,
    prefs: { hide_spend: pr?.hide_spend === true, cpl_mode: pr?.cpl_mode === "ad_only" ? "ad_only" : "blended" },
    notes: new Map(((notes.data ?? []) as { month: string; notes: string }[]).map((n) => [String(n.month).slice(0, 7), n.notes])),
    overrides: monthSpend.filter((r) => r.kind === "override"),
    actuals,
    lastSync: s ? { finished_at: s.finished_at, status: String(s.status), possible_splits: s.report?.possible_splits ?? [] } : null,
    repReporting: !!(crm.data as { sales_rep_field?: string | null } | null)?.sales_rep_field,
    months,
  };
}
