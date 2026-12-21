// Shared contracts. Must mirror db/migrations; change both in the same PR.

export const MEMBERSHIP_ROLES = ["operator", "client_owner"] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];
/** Effective role in the console: Flo Media admins are global, not per-membership. */
export type EffectiveRole = "flo_admin" | MembershipRole;

export const PROVIDERS = [
  "google_ads", "ga4", "search_console", "meta_ads",
  "callrail", "jobtread", "gohighlevel", "base44",
  "google_business_profile", "microsoft_ads",
] as const;
export type Provider = (typeof PROVIDERS)[number];

export type ConnectionStatus = "pending" | "active" | "error" | "disabled";
export type SyncStatus = "queued" | "running" | "succeeded" | "failed" | "dead_letter";

export interface Client {
  id: string;
  slug: string;
  name: string;
  business_timezone: string;
  trades: string[];
  service_zips: string[];
  monthly_budget_cap: number | null;
  website_url: string | null;
  is_active: boolean;
}

/** secret_ref is deliberately absent: only the worker's service role can read it. */
export interface Connection {
  id: string;
  client_id: string;
  provider: Provider;
  external_account_id: string;
  status: ConnectionStatus;
  last_synced_at: string | null;
  last_error: string | null;
}

export interface SyncRun {
  id: string;
  client_id: string;
  connection_id: string;
  status: SyncStatus;
  records_read: number;
  records_written: number;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
}

/** Console modules. Unreleased ones render as unavailable — never with fake metrics. */
export const MODULES = [
  { key: "overview", label: "Overview", released: true },
  { key: "paid-media", label: "Paid media", released: true },
  { key: "analytics", label: "Lead ledger", released: true },
  { key: "website", label: "Website", released: true },
  { key: "seo", label: "SEO / search", released: true },
  { key: "funnel", label: "Lead funnel", released: false },
  { key: "reputation", label: "Reputation", released: false },
  { key: "reports", label: "Reports", released: false },
  { key: "approvals", label: "Approvals", released: false },
  { key: "playbook", label: "Playbook", released: true },
  { key: "integrations", label: "Integrations", released: true },
  { key: "settings", label: "Settings & team", released: true },
] as const;

export const LEAD_STATUSES = ["new", "contacted", "booked", "quoted", "won", "lost", "spam"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** Default stage names. Each client can rename them in its playbook. */
export const DEFAULT_STAGE_LABEL: Record<LeadStatus, string> = {
  new: "New", contacted: "Contacted", booked: "Appointment booked", quoted: "Quoted",
  won: "Won (signed)", lost: "Lost", spam: "Spam / not a lead",
};

/** Shared channels: every client's own sources map to one of these, so clients stay comparable. */
export const LEAD_CHANNELS = [
  "paid_search", "paid_social", "local_services", "seo_organic", "maps_profile", "marketplace",
  "partner_program", "referral", "repeat_customer", "website_direct", "direct_call",
  "print_signs", "tv_radio", "events", "other",
] as const;
export type LeadChannel = (typeof LEAD_CHANNELS)[number];
export const CHANNEL_LABEL: Record<LeadChannel, string> = {
  paid_search: "Paid search (Google / Bing ads)", paid_social: "Paid social (Meta, TikTok…)",
  local_services: "Google Local Services", seo_organic: "Organic search (SEO)",
  maps_profile: "Google Business Profile / Maps", marketplace: "Lead marketplaces (Angi, Yelp…)",
  partner_program: "Manufacturer / partner programs", referral: "Referrals", repeat_customer: "Repeat customers",
  website_direct: "Website (direct)", direct_call: "Phone calls", print_signs: "Print, flyers & signs",
  tv_radio: "TV, streaming & radio", events: "Events & shows", other: "Other",
};

export interface LeadSourceRow {
  id: string; client_id: string; name: string; channel: LeadChannel; is_paid: boolean;
  watch: boolean; active: boolean; sort_order: number;
}

export const GOAL_METRICS = ["leads", "appointments", "won", "revenue", "close_rate"] as const;
export type GoalMetric = (typeof GOAL_METRICS)[number];
export const GOAL_METRIC_LABEL: Record<GoalMetric, string> = {
  leads: "Leads", appointments: "Appointments", won: "Jobs won", revenue: "Won revenue ($)", close_rate: "Close rate (%)",
};
export const GOAL_PERIODS = ["month", "quarter", "year"] as const;
export type GoalPeriod = (typeof GOAL_PERIODS)[number];

export interface Goal {
  id: string; metric: GoalMetric; period: GoalPeriod; target: number;
  channel: LeadChannel | null; lead_source_id: string | null; note: string | null;
}

export interface Playbook {
  client_id: string;
  stage_labels: Partial<Record<LeadStatus, string>>;
  hidden_stages: LeadStatus[];
  close_rate_basis: "leads" | "appointments";
  spam_counts: boolean;
  week_starts_on: 0 | 1;
  win_definition: "status" | "signed_contract";
  business_goals: string;
  marketing_notes: string;
}

export interface Lead {
  id: string;
  client_id: string;
  received_at: string;
  lead_source_id: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  service: string | null;
  zip: string | null;
  notes: string | null;
  status: LeadStatus;
  job_value: number | null;
  won_at: string | null;
  /** When an appointment was set (from the CRM). Counts as an appointment even if later lost. */
  appointment_at?: string | null;
  /** "jobtread" etc. when the CRM owns this lead's stage and value; null for leads typed in. */
  external_source?: string | null;
}
