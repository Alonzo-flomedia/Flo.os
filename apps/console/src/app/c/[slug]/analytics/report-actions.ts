"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { canOperate, getClientContext, requireUser } from "@/lib/access";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const money = (v: string) => {
  const n = Number(v.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
};

async function staff(form: FormData) {
  const slug = str(form, "slug");
  const { client, role } = await getClientContext(slug); // 404s for other tenants
  if (!canOperate(role)) throw new Error("Only Flo Media staff can change this.");
  const { supabase } = await requireUser();
  return { slug, client, supabase };
}

function done(slug: string, back: string, msg?: string): never {
  revalidatePath(`/c/${slug}/analytics`, "layout");
  const sep = back.includes("?") ? "&" : "?";
  redirect(`/c/${slug}/analytics${back}${msg ? `${sep}msg=${encodeURIComponent(msg)}` : ""}`);
}

/** Per-user display choices: Hide spend and the CPL mode. Saved until changed. */
export async function savePreference(form: FormData) {
  const slug = str(form, "slug");
  await getClientContext(slug);
  const { supabase, user } = await requireUser();
  const patch: Record<string, unknown> = { user_id: user.id, updated_at: new Date().toISOString() };
  if (form.has("hide_spend")) patch.hide_spend = str(form, "hide_spend") === "1";
  if (form.has("cpl_mode")) patch.cpl_mode = str(form, "cpl_mode") === "ad_only" ? "ad_only" : "blended";
  const { error } = await supabase.from("user_preferences").upsert(patch, { onConflict: "user_id" });
  done(slug, str(form, "back"), error ? "Couldn't save that preference." : undefined);
}

/** The same choices, saved in the background from the instant switch (no page reload). */
export async function setPreference(slug: string, choice: { hide_spend: boolean; cpl_mode: "blended" | "ad_only" }) {
  await getClientContext(slug);
  const { supabase, user } = await requireUser();
  const { error } = await supabase.from("user_preferences").upsert(
    { user_id: user.id, hide_spend: choice.hide_spend === true, cpl_mode: choice.cpl_mode === "ad_only" ? "ad_only" : "blended", updated_at: new Date().toISOString() },
    { onConflict: "user_id" });
  return !error;
}

/** Edit Month: notes and per-source spend overrides (ADR 0009 answer B). Staff only. */
export async function saveMonth(form: FormData) {
  const { slug, client, supabase } = await staff(form);
  const month = str(form, "month");
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("bad month");
  const day = `${month}-01`;
  const { error: ne } = await supabase.from("month_notes")
    .upsert({ client_id: client.id, month: day, notes: str(form, "notes").slice(0, 4000) }, { onConflict: "client_id,month" });
  if (ne) done(slug, str(form, "back"), "Couldn't save the notes.");
  for (const [k, v] of form.entries()) {
    if (!k.startsWith("ov_")) continue;
    const source = k.slice(3);
    const raw = String(v).trim();
    if (raw === "") {
      await supabase.from("source_month_spend").delete()
        .match({ client_id: client.id, month: day, lead_source_id: source, kind: "override" });
      continue;
    }
    const amount = money(raw);
    if (amount == null) done(slug, str(form, "back"), `"${raw}" isn't an amount.`);
    const { error } = await supabase.from("source_month_spend").upsert(
      { client_id: client.id, month: day, lead_source_id: source, kind: "override", amount },
      { onConflict: "client_id,month,lead_source_id,kind" });
    if (error) done(slug, str(form, "back"), "Couldn't save the spend overrides.");
  }
  done(slug, str(form, "back"), "Month saved.");
}

// ---- Reporting setup (staff) -----------------------------------------------------------------

export async function saveSpendLine(form: FormData) {
  const { slug, client, supabase } = await staff(form);
  const id = str(form, "id");
  const amount = money(str(form, "amount"));
  if (amount == null) done(slug, "/setup", "Enter an amount.");
  const row = {
    client_id: client.id, name: str(form, "name").slice(0, 80), category: str(form, "category"), amount,
    frequency: str(form, "frequency") === "annually" ? "annually" : "monthly",
    annual_display: str(form, "annual_display") === "lump" ? "lump" : "spread",
    start_date: str(form, "start_date"), end_date: str(form, "end_date") || null, updated_at: new Date().toISOString(),
  };
  if (!row.name || !row.start_date) done(slug, "/setup", "A line needs a name and a start date.");
  const res = id
    ? await supabase.from("spend_lines").update(row).eq("id", id).eq("client_id", client.id).select("id").single()
    : await supabase.from("spend_lines").insert(row).select("id").single();
  if (res.error || !res.data) done(slug, "/setup", res.error?.code === "23514" ? "Check the dates and amount." : "Couldn't save the line.");
  const lineId = res.data.id as string;
  // Tags and ad accounts: replace this line's own links with what the form says.
  const sources = form.getAll("source").map(String);
  const accounts = form.getAll("account").map(String);
  const campaign = str(form, "campaign_type").toUpperCase() || null;
  await supabase.from("spend_line_sources").delete().eq("spend_line_id", lineId);
  if (sources.length) await supabase.from("spend_line_sources").insert(sources.map((s) => ({ spend_line_id: lineId, client_id: client.id, lead_source_id: s })));
  await supabase.from("spend_line_accounts").delete().eq("spend_line_id", lineId);
  if (accounts.length) {
    const { data: conns } = await supabase.from("connections").select("id, provider").in("id", accounts).eq("client_id", client.id);
    const rows = (conns ?? []).map((c) => ({
      spend_line_id: lineId, client_id: client.id, connection_id: c.id as string,
      campaign_type: c.provider === "google_ads" ? campaign : null,
    }));
    const { error } = await supabase.from("spend_line_accounts").insert(rows);
    if (error) done(slug, "/setup", "Saved, but the ad account link was refused. Campaign type must be letters and underscores, like LOCAL_SERVICES.");
  }
  done(slug, "/setup", "Spend line saved.");
}

export async function deleteSpendLine(form: FormData) {
  const { slug, client, supabase } = await staff(form);
  await supabase.from("spend_lines").delete().eq("id", str(form, "id")).eq("client_id", client.id);
  done(slug, "/setup", "Spend line removed.");
}

export async function saveSalesperson(form: FormData) {
  const { slug, client, supabase } = await staff(form);
  const id = str(form, "id");
  if (id) {
    await supabase.from("salespeople").update({ active: str(form, "active") === "1" }).eq("id", id).eq("client_id", client.id);
  } else {
    const name = str(form, "name").slice(0, 80);
    if (!name) done(slug, "/setup", "Enter a name.");
    const { error } = await supabase.from("salespeople").insert({ client_id: client.id, name, active: true });
    if (error) done(slug, "/setup", error.code === "23505" ? "That person is already listed." : "Couldn't add them.");
  }
  done(slug, "/setup");
}

const numbers = (v: string) => v.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

/** A job group: one deal split into several CRM jobs. Staff type job numbers; we store CRM job ids. */
export async function saveJobGroup(form: FormData) {
  const { slug, client, supabase } = await staff(form);
  const decision = str(form, "decision") === "do_not_group" ? "do_not_group" : "group";
  const name = str(form, "name").slice(0, 120);
  const note = str(form, "note").slice(0, 2000);
  if (decision === "do_not_group") {
    const nums = numbers(str(form, "jobs"));
    if (nums.length < 2) done(slug, "/setup", "List at least two job numbers.");
    const { error } = await supabase.from("crm_job_groups").insert({ client_id: client.id, name: name || nums.join(", "), decision, job_numbers: nums, note });
    done(slug, "/setup", error ? "Couldn't save that decision." : "Saved: these jobs won't be suggested as a split again.");
  }
  const parent = str(form, "parent");
  const children = numbers(str(form, "jobs")).filter((n) => n !== parent);
  if (!parent || children.length === 0) done(slug, "/setup", "Enter the main job number and at least one unit job number.");
  const { data } = await supabase.from("leads").select("crm_number, external_id")
    .eq("client_id", client.id).eq("external_source", "jobtread").in("crm_number", [parent, ...children]);
  const idOf = new Map((data ?? []).map((r) => [String(r.crm_number), String(r.external_id)]));
  const missing = [parent, ...children].filter((n) => !idOf.has(n));
  if (missing.length) done(slug, "/setup", `Not found in the synced jobs: ${missing.join(", ")}.`);
  const { error } = await supabase.from("crm_job_groups").insert({
    client_id: client.id, name, decision, note, parent_job_id: idOf.get(parent), child_job_ids: children.map((n) => idOf.get(n)!),
  });
  done(slug, "/setup", error ? (error.code === "23505" ? "That main job already has a group." : "Couldn't save the group.")
    : "Group saved. It counts once the next CRM sync runs.");
}

export async function endJobGroup(form: FormData) {
  const { slug, client, supabase } = await staff(form);
  await supabase.from("crm_job_groups").update({ active: false }).eq("id", str(form, "id")).eq("client_id", client.id);
  done(slug, "/setup", "Group ended. Its jobs count on their own from the next CRM sync.");
}

/** The financials switch on the team list (staff only; enforced in Postgres too). */
export async function setMemberFinancials(form: FormData) {
  const slug = str(form, "slug");
  const { client, role } = await getClientContext(slug);
  if (!canOperate(role)) throw new Error("Only Flo Media staff can change this.");
  const { supabase } = await requireUser();
  await supabase.rpc("set_member_financials", { p_client: client.id, p_user: str(form, "user"), p_on: str(form, "on") === "1" });
  revalidatePath(`/c/${slug}/settings`);
}

/** Counting rules for the reporting views (ADR 0009 settings 1, 4, 5, 7, ranking, totals). */
export async function saveCountingRules(form: FormData) {
  const { slug, client, supabase } = await staff(form);
  const w = (k: string) => Math.max(0, Math.min(100, Math.round(Number(str(form, k)) || 0)));
  const { error } = await supabase.from("client_playbook").update({
    appointment_rule: str(form, "appointment_rule") === "field_only" ? "field_only" : "stage_or_field",
    unlisted_sources: str(form, "unlisted_sources") === "skip" ? "skip" : "count",
    month_boundary: str(form, "month_boundary") === "utc" ? "utc" : "business_tz",
    reporting_starts_on: str(form, "reporting_starts_on") || null,
    spend_total_includes_untagged: str(form, "includes_untagged") === "1",
    weekly_highlight_source: str(form, "highlight") || null,
    ranking_weights: { set_rate: w("w_set_rate"), avg_job: w("w_avg_job"), cpl: w("w_cpl"), cpa: w("w_cpa") },
  }).eq("client_id", client.id);
  done(slug, "/setup", error ? (error.code === "22023" ? "Ranking weights can't all be zero." : "Couldn't save the rules.") : "Counting rules saved.");
}

/** Which lead sources the views count. */
export async function saveCountedSources(form: FormData) {
  const { slug, client, supabase } = await staff(form);
  const on = new Set(form.getAll("counted").map(String));
  const { data } = await supabase.from("lead_sources").select("id, counted, color").eq("client_id", client.id);
  for (const s of data ?? []) {
    const want = on.has(String(s.id));
    const raw = str(form, `color_${s.id}`).toLowerCase();
    const color = /^#[0-9a-f]{6}$/.test(raw) ? raw : (s.color ?? null);
    if (s.counted !== want || color !== (s.color ?? null)) {
      await supabase.from("lead_sources").update({ counted: want, color }).eq("id", s.id).eq("client_id", client.id);
    }
  }
  done(slug, "/setup", "Counted sources and colors saved.");
}
