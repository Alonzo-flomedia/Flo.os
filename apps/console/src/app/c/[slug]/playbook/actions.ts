"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { GOAL_METRICS, GOAL_PERIODS, LEAD_CHANNELS, LEAD_STATUSES } from "@flo-os/contracts";
import { getClientContext, requireUser } from "@/lib/access";

// Every write goes through RLS: only operators and admins can change a client's playbook.
async function ctx(form: FormData) {
  const slug = String(form.get("slug"));
  const { client } = await getClientContext(slug);
  const { supabase } = await requireUser();
  return { slug, client, supabase };
}
function done(slug: string, msg: string, anchor = ""): never {
  revalidatePath(`/c/${slug}`, "layout");
  redirect(`/c/${slug}/playbook?msg=${encodeURIComponent(msg)}${anchor}`);
}
function fail(slug: string, error: { code?: string; message: string }, anchor = ""): never {
  const msg = error.code === "42501" ? "Only Flo Media staff can change the playbook."
    : error.code === "23505" ? "This client already has a source with that name."
    : error.code === "23503" ? "That source has leads, so it can't be deleted. Switch it off instead."
    : error.code === "23514" ? "That value isn't allowed." : error.message;
  redirect(`/c/${slug}/playbook?err=${encodeURIComponent(msg)}${anchor}`);
}
const has = (form: FormData, k: string) => form.get(k) === "on";

export async function saveFocus(form: FormData) {
  const { slug, client, supabase } = await ctx(form);
  const { data, error } = await supabase.from("client_playbook").update({
    business_goals: String(form.get("business_goals") ?? "").slice(0, 4000),
    marketing_notes: String(form.get("marketing_notes") ?? "").slice(0, 4000),
  }).eq("client_id", client.id).select("client_id");
  if (error) fail(slug, error, "#focus");
  if (!data?.length) fail(slug, { code: "42501", message: "" }, "#focus");
  done(slug, "Goals and tactics saved.", "#focus");
}

export async function saveStages(form: FormData) {
  const { slug, client, supabase } = await ctx(form);
  const labels: Record<string, string> = {};
  const hidden: string[] = [];
  for (const s of LEAD_STATUSES) {
    const v = String(form.get(`label_${s}`) ?? "").trim();
    if (v) labels[s] = v.slice(0, 40);
    if (s !== "new" && s !== "won" && !has(form, `use_${s}`)) hidden.push(s);
  }
  const { data, error } = await supabase.from("client_playbook")
    .update({ stage_labels: labels, hidden_stages: hidden }).eq("client_id", client.id).select("client_id");
  if (error) fail(slug, error, "#stages");
  if (!data?.length) fail(slug, { code: "42501", message: "" }, "#stages");
  done(slug, "Stages saved.", "#stages");
}

export async function saveRules(form: FormData) {
  const { slug, client, supabase } = await ctx(form);
  const basis = String(form.get("close_rate_basis"));
  const win = String(form.get("win_definition"));
  const week = Number(form.get("week_starts_on"));
  const { data, error } = await supabase.from("client_playbook").update({
    close_rate_basis: basis === "appointments" ? "appointments" : "leads",
    spam_counts: has(form, "spam_counts"),
    week_starts_on: week === 1 ? 1 : 0,
    win_definition: win === "signed_contract" ? "signed_contract" : "status",
  }).eq("client_id", client.id).select("client_id");
  if (error) fail(slug, error, "#rules");
  if (!data?.length) fail(slug, { code: "42501", message: "" }, "#rules");
  done(slug, "Counting rules saved.", "#rules");
}

export async function addSource(form: FormData) {
  const { slug, client, supabase } = await ctx(form);
  const channel = String(form.get("channel"));
  const { error } = await supabase.from("lead_sources").insert({
    client_id: client.id, name: String(form.get("name") ?? "").trim(),
    channel: LEAD_CHANNELS.includes(channel as never) ? channel : "other",
    is_paid: has(form, "is_paid"), sort_order: Number(form.get("sort_order")) || 100,
  });
  if (error) fail(slug, error, "#sources");
  done(slug, "Source added.", "#sources");
}

export async function updateSource(form: FormData) {
  const { slug, supabase } = await ctx(form);
  const channel = String(form.get("channel"));
  const { data, error } = await supabase.from("lead_sources").update({
    name: String(form.get("name") ?? "").trim(),
    channel: LEAD_CHANNELS.includes(channel as never) ? channel : "other",
    is_paid: has(form, "is_paid"), watch: has(form, "watch"), active: has(form, "active"),
    sort_order: Number(form.get("sort_order")) || 100,
  }).eq("id", String(form.get("id"))).select("id");
  if (error) fail(slug, error, "#sources");
  if (!data?.length) fail(slug, { code: "42501", message: "" }, "#sources");
  done(slug, "Source saved.", "#sources");
}

export async function deleteSource(form: FormData) {
  const { slug, supabase } = await ctx(form);
  const { data, error } = await supabase.from("lead_sources").delete().eq("id", String(form.get("id"))).select("id");
  if (error) fail(slug, error, "#sources");
  if (!data?.length) fail(slug, { code: "42501", message: "" }, "#sources");
  done(slug, "Source deleted.", "#sources");
}

export async function addGoal(form: FormData) {
  const { slug, client, supabase } = await ctx(form);
  const metric = String(form.get("metric"));
  const period = String(form.get("period"));
  const scope = String(form.get("scope") ?? "");
  const target = Number(String(form.get("target") ?? "").replace(/[$,%\s]/g, ""));
  if (!GOAL_METRICS.includes(metric as never) || !GOAL_PERIODS.includes(period as never) || !(target > 0)) {
    redirect(`/c/${slug}/playbook?err=${encodeURIComponent("Pick a measure, a period and a target above zero.")}#goals`);
  }
  const { error } = await supabase.from("client_goals").insert({
    client_id: client.id, metric, period, target,
    channel: scope.startsWith("channel:") ? scope.slice(8) : null,
    lead_source_id: scope.startsWith("source:") ? scope.slice(7) : null,
    note: String(form.get("note") ?? "").trim().slice(0, 200) || null,
  });
  if (error) fail(slug, error, "#goals");
  done(slug, "Goal added.", "#goals");
}

export async function deleteGoal(form: FormData) {
  const { slug, supabase } = await ctx(form);
  const { error } = await supabase.from("client_goals").delete().eq("id", String(form.get("id")));
  if (error) fail(slug, error, "#goals");
  done(slug, "Goal removed.", "#goals");
}
