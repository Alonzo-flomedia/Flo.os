"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/access";
import { isCall } from "@/lib/cards";

const KINDS = ["decision", "observation", "outcome", "client_feedback", "lesson"];
const VERDICTS = ["pending", "worked", "did_not_work", "mixed", "unclear"];
const opt = (v: FormDataEntryValue | null) => { const s = String(v ?? "").trim(); return s || null; };
const METRICS = ["leads", "appointments", "won", "revenue", "close_rate"];
// A measurable expectation the nightly job checks: only when metric, comparator and target are all given.
function metricFrom(form: FormData) {
  const metric = String(form.get("m_metric") ?? ""), target = Number(form.get("m_target"));
  if (!METRICS.includes(metric) || !Number.isFinite(target) || String(form.get("m_target") ?? "") === "") return null;
  const m: Record<string, unknown> = { metric, comparator: form.get("m_cmp") === "at_most" ? "at_most" : "at_least", target };
  if (opt(form.get("channel"))) m.channel = String(form.get("channel"));
  return m;
}
/** Back to the list the person was looking at, with a message. */
function back(form: FormData, key: "msg" | "err", text: string): never {
  const q = new URLSearchParams({ [key]: text });
  const filter = opt(form.get("filter"));
  if (filter) q.set("client", filter);
  redirect(`/memory?${q}`);
}
const refresh = () => revalidatePath("/", "layout");   // cards also show on every client's Overview

export type DecideState = { ok?: string; error?: string } | undefined;

/** Act, Watch or Ignore. RLS and the alert function allow Flo Media admins only. */
export async function decide(_: DecideState, form: FormData): Promise<DecideState> {
  const { supabase } = await requireUser();
  const call = form.get("call");
  if (!isCall(call)) return { error: "Pick Act, Watch or Ignore." };
  let id = opt(form.get("id"));
  if (!id) {
    const { data, error } = await supabase.rpc("open_alert_card", { p_client: String(form.get("client")), p_alert: String(form.get("alert")) });
    if (error) return { error: error.code === "55000" ? "This alert has cleared since the page loaded. Reload to see what's current."
      : error.code === "42501" ? "Only Flo Media admins can decide." : "That didn't save. Try again." };
    id = String(data);
  }
  const { data, error } = await supabase.from("flo_memory").update({
    call, call_why: opt(form.get("call_why")),
    cause: call === "ignore" ? null : opt(form.get("cause")),
    review_on: call === "ignore" ? null : opt(form.get("review_on")),
  }).eq("id", id).select("id");
  if (error || !data?.length) return { error: "That didn't save. Try again." };
  refresh();
  return { ok: call === "ignore" ? "Ignored." : call === "watch" ? "Watching it." : "Saved. It's in progress." };
}

export async function addMemory(form: FormData) {
  const { supabase } = await requireUser();
  const type = String(form.get("type"));
  const deciding = type === "decide" || isCall(type);
  if (!deciding && !KINDS.includes(type)) back(form, "err", "Pick a type.");
  const metric = metricFrom(form), review = opt(form.get("review_on"));
  if (metric && (!opt(form.get("client_id")) || !review)) back(form, "err", "An automatic check needs a client and a check date.");
  const { error } = await supabase.from("flo_memory").insert({
    client_id: opt(form.get("client_id")), kind: deciding ? "decision" : type,
    needs_call: type === "decide", call: isCall(type) ? type : null,
    title: String(form.get("title") ?? "").trim(), details: String(form.get("details") ?? "").trim(),
    action: opt(form.get("action")), channel: opt(form.get("channel")),
    tags: String(form.get("tags") ?? "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 20),
    happened_on: opt(form.get("happened_on")) ?? undefined,
    expected: opt(form.get("expected")), review_on: review, metric,
  });
  if (error) back(form, "err", error.code === "42501" ? "Admins only." : error.message);
  refresh();
  back(form, "msg", "Saved.");
}

/** What was done, and when to check it. */
export async function saveAction(form: FormData) {
  const { supabase } = await requireUser();
  const { error } = await supabase.from("flo_memory")
    .update({ action: opt(form.get("action")), review_on: opt(form.get("review_on")) }).eq("id", String(form.get("id")));
  if (error) back(form, "err", error.code === "22023" ? "This card has an automatic check, so it needs a check date." : error.message);
  refresh();
  back(form, "msg", "Saved.");
}

export async function recordResult(form: FormData) {
  const { supabase } = await requireUser();
  const verdict = String(form.get("verdict"));
  if (!VERDICTS.includes(verdict)) back(form, "err", "Pick a result.");
  const why = opt(form.get("why"));
  const { error } = await supabase.from("flo_memory")
    .update({ verdict, result: opt(form.get("result")), ...(why ? { details: why, why_pending: false } : {}) }).eq("id", String(form.get("id")));
  if (error) back(form, "err", error.message);
  refresh();
  back(form, "msg", "Saved.");
}

export async function deleteMemory(form: FormData) {
  const { supabase } = await requireUser();
  const { error } = await supabase.from("flo_memory").delete().eq("id", String(form.get("id")));
  if (error) back(form, "err", error.message);
  refresh();
  back(form, "msg", "Deleted.");
}
