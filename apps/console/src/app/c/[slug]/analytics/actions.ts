"use server";
import { revalidatePath } from "next/cache";
import { LEAD_STATUSES } from "@flo-os/contracts";
import { requireUser } from "@/lib/access";
import { noonIn } from "@/lib/time";

export type LeadFormState = { ok?: string; error?: string } | undefined;
const opt = (v: FormDataEntryValue | null) => { const s = String(v ?? "").trim(); return s === "" ? null : s; };
const money = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").replace(/[$,\s]/g, "");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};

export async function addLead(_: LeadFormState, form: FormData): Promise<LeadFormState> {
  const { supabase } = await requireUser();
  const sourceId = String(form.get("source") ?? "");
  const status = String(form.get("status") ?? "new");
  const zip = opt(form.get("zip"));
  const value = money(form.get("job_value"));
  if (!sourceId) return { error: "Pick where the lead came from." };
  if (!LEAD_STATUSES.includes(status as never)) return { error: "Unknown stage." };
  if (zip && !/^\d{5}$/.test(zip)) return { error: "ZIP must be 5 digits." };
  if (Number.isNaN(value)) return { error: "Job value must be a number." };
  const received = opt(form.get("received_at"));
  const { error } = await supabase.from("leads").insert({
    client_id: String(form.get("client")), lead_source_id: sourceId, status, zip, job_value: value,
    contact_name: opt(form.get("contact_name")), phone: opt(form.get("phone")), email: opt(form.get("email")),
    service: opt(form.get("service")), notes: opt(form.get("notes")),
    ...(received ? { received_at: noonIn(received).toISOString() } : {}),
  });
  if (error) {
    return { error: error.code === "42501" ? "You don't have access to this client."
      : error.code === "23503" ? "That source isn't one of this client's sources." : error.message };
  }
  revalidatePath(`/c/${String(form.get("slug"))}/analytics`);
  return { ok: "Lead added." };
}

export async function updateLead(form: FormData) {
  const { supabase } = await requireUser();
  const status = String(form.get("status"));
  const value = money(form.get("job_value"));
  if (!LEAD_STATUSES.includes(status as never) || Number.isNaN(value)) return;
  // CRM-synced leads are skipped: the next sync would undo the edit.
  await supabase.from("leads").update({ status, job_value: value }).eq("id", String(form.get("lead")))
    .is("external_source", null);
  revalidatePath(`/c/${String(form.get("slug"))}/analytics`);
}

export async function deleteLead(form: FormData) {
  const { supabase } = await requireUser();
  await supabase.from("leads").delete().eq("id", String(form.get("lead"))) // RLS: staff only
    .is("external_source", null);                                        // synced leads come back
  revalidatePath(`/c/${String(form.get("slug"))}/analytics`);
}
