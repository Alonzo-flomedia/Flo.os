import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "./all-rows";
import {
  addDays, addMonths, monthOf, reportSettings,
  type AdActuals, type CplMode, type JobGroupInfo, type MonthSpend, type RLead, type ReportInput,
  type RSource, type SpendLine,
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

const allLeads = (supabase: SupabaseClient, clientId: string) => allRows<RLead>((from, to) =>
  supabase.from("leads").select(LEAD_COLS).eq("client_id", clientId).order("received_at").order("id").range(from, to));

/** Stops the report when a read it counts with failed, instead of showing a wrong number or $0. */
function must(...results: { error: { message: string } | null }[]) {
  const bad = results.find((r) => r.error);
  if (bad) throw new Error(bad.error!.message);
}

export async function loadReportData(
  supabase: SupabaseClient, client: { id: string; business_timezone: string },
): Promise<ReportData> {
  const id = client.id;
  const { data: fin, error: finError } = await supabase.rpc("my_financials", { p_client: id });
  must({ error: finError });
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
  must(src, pb, groups);
  const settings = reportSettings(pb.data, client.business_timezone);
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
    must(l, tags, accts, ms, hist);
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
      const { data: cost, error: costError } = await supabase.rpc("ad_spend_by_month", { p_client: id, p_from: from, p_to: addDays(new Date().toISOString().slice(0, 10), 1) });
      must({ error: costError });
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
