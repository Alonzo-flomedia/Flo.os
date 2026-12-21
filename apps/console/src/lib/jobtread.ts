import "server-only";
import type { LeadStatus } from "@flo-os/contracts";

// JobTread (Pave API), read-only. One JobTread job = one lead (ADR 0006):
//   received   = when the job was created
//   source     = the client's source field (an option field on the job)
//   appointment= the client's appointment field (a date on the job)
//   won        = at least one approved customer order (proposal, contract, change order);
//                value = all approved customer orders, won_at = the first approval
//   stage      = otherwise the client's stage field, mapped in crm_settings.stage_map
//   rep        = the client's sales rep field (optional)
// Weekly facts (ADR 0009): when the appointment field was filled in, the first estimate's issue
// date, and the first signed estimate (time + value, no change orders), per crm_settings.estimate_doc_names.
// Job groups: a child job never counts on its own; its approvals roll into the parent.

const ENDPOINT = "https://api.jobtread.com/pave";
const PAGE_SIZE = 30; // JobTread rejects larger pages with nested fields

type Query = Record<string, unknown>;

async function pave<T>(grantKey: string, query: Query): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: { $: { grantKey }, ...query } }),
      cache: "no-store",
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    if (!res.ok) {
      // Never echo the request: it carries the key.
      throw new Error(`JobTread returned ${res.status}${res.status === 401 || res.status === 403 ? " (check the grant key)" : ""}`);
    }
    const body = await res.json();
    if (body?.errors) throw new Error(`JobTread error: ${JSON.stringify(body.errors).slice(0, 300)}`);
    return (body?.data ?? body) as T;
  }
}

/** Checks a grant key and returns the organization it belongs to. */
export async function verifyGrant(grantKey: string): Promise<{ id: string; name: string }> {
  const r = await pave<{ currentGrant?: { organization?: { id: string; name: string } } }>(grantKey, {
    currentGrant: { organization: { id: {}, name: {} } },
  });
  const org = r.currentGrant?.organization;
  if (!org?.id) throw new Error("That key isn't linked to a JobTread organization.");
  return org;
}

export type JtJob = {
  id: string; number?: string | null; createdAt: string;
  location?: { address?: string | null; account?: { name?: string | null } | null } | null;
  customFieldValues?: { nodes?: { value: unknown; createdAt?: string | null; customField?: { name?: string } | null }[] } | null;
  approvedOrders?: { count?: number | null; sum?: number | string | null; min?: string | null } | null;
  firstSent?: { min?: string | null } | null;
  firstSigned?: { nodes?: { closedAt?: string | null; priceWithTax?: number | string | null }[] | null } | null;
};

export type CrmSettings = {
  source_field: string; appointment_field: string; stage_field: string;
  stage_map: Record<string, LeadStatus>;
  sales_rep_field: string | null;
  estimate_doc_names: string[];
  not_splits: string[][]; // job numbers a person decided are not one split deal
};
export const DEFAULT_SETTINGS: CrmSettings = {
  source_field: "Source", appointment_field: "Appointment", stage_field: "Status", stage_map: {},
  sales_rep_field: null, estimate_doc_names: ["Proposal", "Contract"], not_splits: [],
};

export async function fetchAllJobs(grantKey: string, orgId: string, s: CrmSettings): Promise<JtJob[]> {
  const nodes = {
    id: {}, number: {}, createdAt: {},
    location: { address: {}, account: { name: {} } },
    customFieldValues: {
      $: { where: [["customField", "name"], "in",
        [s.source_field, s.appointment_field, s.stage_field, ...(s.sales_rep_field ? [s.sales_rep_field] : [])]] },
      nodes: { value: {}, createdAt: {}, customField: { name: {} } },
    },
    firstSent: {
      _: "documents",
      $: { where: { and: [["type", "customerOrder"], ["name", "in", s.estimate_doc_names], ["status", "!=", "draft"]] } },
      min: { $: "issueDate" },
    },
    firstSigned: {
      _: "documents",
      $: { where: { and: [["type", "customerOrder"], ["name", "in", s.estimate_doc_names], ["status", "approved"]] },
           sortBy: [{ field: "closedAt" }], size: 1 },
      nodes: { closedAt: {}, priceWithTax: {} },
    },
    approvedOrders: {
      _: "documents",
      $: { where: { and: [["type", "customerOrder"], ["status", "approved"]] } },
      count: {}, sum: { $: "priceWithTax" }, min: { $: "closedAt" },
    },
  };
  const all: JtJob[] = [];
  let page: string | null = null;
  for (let i = 0; i < 1000; i++) {
    const r: { organization?: { jobs?: { nodes?: JtJob[]; nextPage?: string | null } } } = await pave(grantKey, {
      organization: {
        $: { id: orgId },
        jobs: { $: { size: PAGE_SIZE, sortBy: [{ field: "createdAt" }], ...(page ? { page } : {}) }, nextPage: {}, nodes },
      },
    });
    const block = r.organization?.jobs;
    if (!block) throw new Error("JobTread returned no jobs block (check the organization).");
    all.push(...(block.nodes ?? []));
    page = block.nextPage ?? null;
    if (!page) return all;
  }
  throw new Error("Too many JobTread pages; stopped.");
}

// ---------------------------------------------------------------------------
// Mapping (pure: no network, no database)
// ---------------------------------------------------------------------------

export type CrmLead = {
  id: string; received_at: string; name: string | null; zip: string | null; source: string | null;
  status: LeadStatus; appointment_at: string | null; won_at: string | null; value: number | null;
  number: string | null; sales_rep: string | null; appointment_set_at: string | null;
  first_estimate_sent_on: string | null; first_signed_at: string | null; first_signed_value: number | null;
  child_signings: { at: string; value: number }[];
};
export type JobGroup = { parent: string; children: string[] };
export type SyncReport = {
  jobs_read: number; leads: number; child_jobs_folded: number; without_source: number;
  possible_splits: string[][]; // job numbers that may be one split deal (same address)
};

const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0)) || 0;

/** When the field got its current value (the CRM's record time), if it has one. */
function fieldSetAt(job: JtJob, name: string): string | null {
  for (const n of job.customFieldValues?.nodes ?? []) {
    if (n?.customField?.name === name && n.value != null && String(n.value).trim() !== "") return n.createdAt ?? null;
  }
  return null;
}

function firstSigning(j: JtJob): { at: string; value: number } | null {
  const d = j.firstSigned?.nodes?.[0];
  return d?.closedAt ? { at: d.closedAt, value: Math.round(num(d.priceWithTax) * 100) / 100 } : null;
}

function field(job: JtJob, name: string): string | null {
  for (const n of job.customFieldValues?.nodes ?? []) {
    if (n?.customField?.name === name) {
      const v = n.value;
      if (v == null) return null;
      const s = typeof v === "string" ? v : String(v);
      return s.trim() === "" ? null : s;
    }
  }
  return null;
}

/** "…, Springfield, CA 90001, USA" -> "90001" */
export function zipOf(address?: string | null): string | null {
  const m = /,\s*[A-Za-z]{2}\s+(\d{5})(?:-\d{4})?\b/.exec(address ?? "");
  return m ? m[1] : null;
}

const STREET_SUFFIXES = new Set([
  "rd", "road", "ln", "lane", "st", "street", "ave", "avenue", "dr", "drive", "ct", "court", "way",
  "blvd", "boulevard", "cir", "circle", "pl", "place", "ter", "terrace", "pkwy", "parkway", "hwy",
  "highway", "loop", "trl", "trail",
]);
/** "12 Oak Hill Rd #2, …" and "12 Oak Hill Ln, …" -> "12 oak hill" */
export function addressKey(address?: string | null): string | null {
  if (!address) return null;
  let street = address.split(",")[0].toLowerCase();
  street = street.replace(/\b(apt|unit|ste|suite|bldg|building)\b.*$/, "").replace(/#.*$/, "");
  const words = street.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  while (words.length > 1 && STREET_SUFFIXES.has(words[words.length - 1])) words.pop();
  if (words.length < 2 || !/^\d/.test(words[0])) return null;
  return words.join(" ");
}

export function mapJobs(jobs: JtJob[], s: CrmSettings, groups: JobGroup[], now = new Date()) {
  const childToParent = new Map<string, string>();
  for (const g of groups) for (const c of g.children) if (c && c !== g.parent) childToParent.set(c, g.parent);

  // Child approvals roll into the parent.
  const extra = new Map<string, { count: number; sum: number; first: string | null; signings: { at: string; value: number }[] }>();
  for (const j of jobs) {
    const parent = childToParent.get(j.id);
    if (!parent) continue;
    const e = extra.get(parent) ?? { count: 0, sum: 0, first: null, signings: [] };
    const sig = firstSigning(j);
    if (sig) e.signings.push(sig);
    e.count += num(j.approvedOrders?.count);
    e.sum += num(j.approvedOrders?.sum);
    const m = j.approvedOrders?.min ?? null;
    if (m && (!e.first || m < e.first)) e.first = m;
    extra.set(parent, e);
  }

  const leads: CrmLead[] = [];
  let folded = 0, withoutSource = 0;
  for (const j of jobs) {
    if (childToParent.has(j.id)) { folded++; continue; }
    const e = extra.get(j.id);
    const count = num(j.approvedOrders?.count) + (e?.count ?? 0);
    const value = Math.round((num(j.approvedOrders?.sum) + (e?.sum ?? 0)) * 100) / 100;
    const own = j.approvedOrders?.min ?? null;
    const firstWin = [own, e?.first ?? null].filter(Boolean).sort()[0] ?? null;

    const source = field(j, s.source_field);
    if (!source) withoutSource++;
    const appt = field(j, s.appointment_field);
    const apptAt = appt ? (Number.isNaN(Date.parse(appt)) ? j.createdAt : new Date(appt).toISOString()) : null;
    const stage = field(j, s.stage_field);
    const mapped = stage ? s.stage_map[stage] : undefined;

    let status: LeadStatus;
    if (count > 0) status = "won";                                   // a win is a fact, never a stage name
    else if (mapped && mapped !== "won") status = mapped;
    else status = apptAt ? "booked" : "new";

    const sig = firstSigning(j);
    leads.push({
      id: j.id, received_at: j.createdAt,
      name: j.location?.account?.name?.trim() || null,
      zip: zipOf(j.location?.address), source, status, appointment_at: apptAt,
      won_at: status === "won" ? firstWin ?? j.createdAt : null,
      value: count > 0 ? value : null,
      number: j.number ? String(j.number) : null,
      sales_rep: s.sales_rep_field ? field(j, s.sales_rep_field)?.trim() || null : null,
      appointment_set_at: appt ? fieldSetAt(j, s.appointment_field) : null,
      first_estimate_sent_on: j.firstSent?.min ? String(j.firstSent.min).slice(0, 10) : null,
      first_signed_at: sig?.at ?? null,
      first_signed_value: sig?.value ?? null,
      child_signings: e?.signings ?? [],
    });
  }

  // Possible split deals: recent won jobs, not grouped, sharing a street address with another
  // won job (one of them without an appointment) or with an existing group's parent.
  const since = now.getTime() - 120 * 864e5;
  const grouped = new Set([...childToParent.keys(), ...groups.map((g) => g.parent)]);
  const parentKeys = new Set(jobs.filter((j) => groups.some((g) => g.parent === j.id))
    .map((j) => addressKey(j.location?.address)).filter(Boolean));
  const byKey = new Map<string, JtJob[]>();
  for (const j of jobs) {
    if (grouped.has(j.id) || num(j.approvedOrders?.count) === 0 || Date.parse(j.createdAt) < since) continue;
    const k = addressKey(j.location?.address);
    if (k) byKey.set(k, [...(byKey.get(k) ?? []), j]);
  }
  const possible_splits: string[][] = [];
  const decided = (s.not_splits ?? []).map((n) => new Set(n));
  for (const [k, list] of byKey) {
    const noAppt = list.some((j) => !field(j, s.appointment_field));
    if (parentKeys.has(k) || (list.length >= 2 && noAppt)) {
      const numbers = list.map((j) => String(j.number ?? j.id));
      if (decided.some((d) => numbers.every((n) => d.has(n)))) continue; // a person said "not one deal"
      possible_splits.push(numbers);
    }
  }

  const report: SyncReport = {
    jobs_read: jobs.length, leads: leads.length, child_jobs_folded: folded,
    without_source: withoutSource, possible_splits,
  };
  return { leads, report };
}
