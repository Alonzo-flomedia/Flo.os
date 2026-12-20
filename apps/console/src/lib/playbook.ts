import "server-only";
import {
  DEFAULT_STAGE_LABEL, LEAD_STATUSES,
  type Goal, type Lead, type LeadSourceRow, type LeadStatus, type Playbook,
} from "@flo-os/contracts";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * One client's way of working: its own sources, stage names, counting rules and goals.
 * Everything that shows lead numbers goes through here, so every page counts the same way.
 */
export type ClientSetup = {
  sources: LeadSourceRow[];
  sourceById: Map<string, LeadSourceRow>;
  playbook: Playbook;
  goals: Goal[];
  label: (s: LeadStatus) => string;
  stages: LeadStatus[]; // the stages this client uses, in order
};

export async function loadSetup(supabase: SupabaseClient, clientId: string): Promise<ClientSetup> {
  const [s, p, g] = await Promise.all([
    supabase.from("lead_sources").select("id, client_id, name, channel, is_paid, watch, active, sort_order")
      .eq("client_id", clientId).order("sort_order").order("name"),
    supabase.from("client_playbook").select("*").eq("client_id", clientId).maybeSingle(),
    supabase.from("client_goals").select("id, metric, period, target, channel, lead_source_id, note")
      .eq("client_id", clientId).order("created_at"),
  ]);
  if (s.error) throw new Error(s.error.message);
  const sources = (s.data ?? []) as LeadSourceRow[];
  const playbook = (p.data ?? {
    client_id: clientId, stage_labels: {}, hidden_stages: [], close_rate_basis: "leads", spam_counts: false,
    week_starts_on: 0, win_definition: "status", business_goals: "", marketing_notes: "",
  }) as Playbook;
  const hidden = new Set(playbook.hidden_stages);
  return {
    sources,
    sourceById: new Map(sources.map((x) => [x.id, x])),
    playbook,
    goals: ((g.data ?? []) as Goal[]).map((x) => ({ ...x, target: Number(x.target) })),
    label: (st) => playbook.stage_labels[st]?.trim() || DEFAULT_STAGE_LABEL[st],
    stages: LEAD_STATUSES.filter((st) => !hidden.has(st)),
  };
}

const REACHED_APPOINTMENT = new Set<LeadStatus>(["booked", "quoted", "won"]);

export type Summary = {
  leads: number; appointments: number; won: number; revenue: number;
  closeRate: number | null; setRate: number | null;
};

/** The one place lead numbers are defined (see docs/decisions/0005-metric-definitions.md). */
export function summarize(leads: Lead[], pb: Playbook): Summary {
  const counted = pb.spam_counts ? leads : leads.filter((l) => l.status !== "spam");
  const won = counted.filter((l) => l.status === "won");
  const appointments = counted.filter((l) => REACHED_APPOINTMENT.has(l.status) || !!l.appointment_at).length;
  const base = pb.close_rate_basis === "appointments" ? appointments : counted.length;
  return {
    leads: counted.length,
    appointments,
    won: won.length,
    revenue: won.reduce((a, l) => a + Number(l.job_value ?? 0), 0),
    closeRate: base > 0 ? won.length / base : null,
    setRate: counted.length > 0 ? appointments / counted.length : null,
  };
}

// ---- periods in the client's own time zone --------------------------------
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
  const months = period === "month" ? 1 : period === "quarter" ? 3 : 12;
  const endM = startMonth + months;
  const start = zonedMidnight(y, startMonth, 1, tz);
  const end = zonedMidnight(endM > 12 ? y + 1 : y, endM > 12 ? endM - 12 : endM, 1, tz);
  const label = period === "month"
    ? start.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: tz })
    : period === "quarter" ? `Q${Math.ceil(startMonth / 3)} ${y}` : String(y);
  return { start, end, label, elapsed: Math.min(1, (now.getTime() - start.getTime()) / (end.getTime() - start.getTime())) };
}

export function goalProgress(goal: Goal, leads: Lead[], setup: ClientSetup, tz: string, now = new Date()) {
  const r = periodRange(goal.period, tz, now);
  const inScope = leads.filter((l) => {
    const t = Date.parse(l.received_at);
    if (t < r.start.getTime() || t >= r.end.getTime()) return false;
    if (goal.lead_source_id) return l.lead_source_id === goal.lead_source_id;
    if (goal.channel) return setup.sourceById.get(l.lead_source_id)?.channel === goal.channel;
    return true;
  });
  const s = summarize(inScope, setup.playbook);
  const actual = goal.metric === "close_rate" ? (s.closeRate ?? 0) * 100
    : goal.metric === "revenue" ? s.revenue
    : goal.metric === "appointments" ? s.appointments
    : goal.metric === "won" ? s.won : s.leads;
  return { ...r, actual, pct: goal.target > 0 ? actual / goal.target : 0 };
}
