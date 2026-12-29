import "server-only";
import {
  DEFAULT_STAGE_LABEL, LEAD_STATUSES,
  type Goal, type LeadSourceRow, type LeadStatus, type Playbook,
} from "@flo-os/contracts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { reportSettings, type ReportSettings } from "./reporting";

/**
 * One client's way of working: its own sources, stage names, counting rules and goals.
 * The counting itself lives in lib/reporting.ts, so every page counts the same way (ADR 0010).
 */
export type SetupSource = LeadSourceRow & { counted: boolean };
export type ClientSetup = {
  sources: SetupSource[];
  sourceById: Map<string, SetupSource>;
  playbook: Playbook;
  settings: ReportSettings;
  goals: Goal[];
  label: (s: LeadStatus) => string;
  stages: LeadStatus[]; // the stages this client uses, in order
};

export async function loadSetup(supabase: SupabaseClient, client: { id: string; business_timezone: string }): Promise<ClientSetup> {
  const clientId = client.id;
  const [s, p, g] = await Promise.all([
    supabase.from("lead_sources").select("id, client_id, name, channel, is_paid, watch, active, sort_order, counted")
      .eq("client_id", clientId).order("sort_order").order("name"),
    supabase.from("client_playbook").select("*").eq("client_id", clientId).maybeSingle(),
    supabase.from("client_goals").select("id, metric, period, target, channel, lead_source_id, note")
      .eq("client_id", clientId).order("created_at"),
  ]);
  // A failed read must not turn into default counting rules or missing sources.
  const failed = s.error ?? p.error ?? g.error;
  if (failed) throw new Error(failed.message);
  const sources = (s.data ?? []) as SetupSource[];
  const playbook = (p.data ?? {
    client_id: clientId, stage_labels: {}, hidden_stages: [], close_rate_basis: "leads", spam_counts: false,
    week_starts_on: 0, win_definition: "status", business_goals: "", marketing_notes: "",
  }) as Playbook;
  const hidden = new Set(playbook.hidden_stages);
  return {
    sources,
    sourceById: new Map(sources.map((x) => [x.id, x])),
    playbook,
    settings: reportSettings(p.data, client.business_timezone),
    goals: ((g.data ?? []) as Goal[]).map((x) => ({ ...x, target: Number(x.target) })),
    label: (st) => playbook.stage_labels[st]?.trim() || DEFAULT_STAGE_LABEL[st],
    stages: LEAD_STATUSES.filter((st) => !hidden.has(st)),
  };
}
