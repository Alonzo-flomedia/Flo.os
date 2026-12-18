// Shared contracts. Must mirror db/migrations; change both in the same PR.

export const MEMBERSHIP_ROLES = ["operator", "client_owner"] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];
/** Effective role in the console: Flo Media admins are global, not per-membership. */
export type EffectiveRole = "flo_admin" | MembershipRole;

export const PROVIDERS = [
  "google_ads", "ga4", "search_console", "meta_ads",
  "callrail", "jobtread", "gohighlevel",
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
  { key: "paid-media", label: "Paid media", released: false },
  { key: "analytics", label: "Lead ledger", released: true },
  { key: "website", label: "Website", released: true },
  { key: "seo", label: "SEO / search", released: true },
  { key: "funnel", label: "Lead funnel", released: false },
  { key: "reputation", label: "Reputation", released: false },
  { key: "reports", label: "Reports", released: false },
  { key: "approvals", label: "Approvals", released: false },
  { key: "integrations", label: "Integrations", released: true },
  { key: "settings", label: "Settings & team", released: true },
] as const;

export const LEAD_STATUSES = ["new", "contacted", "booked", "quoted", "won", "lost", "spam"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LEAD_SOURCES = [
  "google_ads", "google_organic", "google_maps", "meta_ads", "referral",
  "website", "phone", "repeat_customer", "other",
] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

export interface Lead {
  id: string;
  client_id: string;
  received_at: string;
  source: LeadSource;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  service: string | null;
  zip: string | null;
  notes: string | null;
  status: LeadStatus;
  job_value: number | null;
  won_at: string | null;
}
