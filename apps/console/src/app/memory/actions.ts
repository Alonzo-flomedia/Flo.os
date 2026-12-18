"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/access";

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
const back = (q: string): never => redirect(`/memory${q}`);

// RLS allows Flo Media admins only; anyone else's writes are rejected by the database.
export async function addMemory(form: FormData) {
  const { supabase } = await requireUser();
  const kind = String(form.get("kind"));
  if (!KINDS.includes(kind)) back("?err=Pick+a+type");
  const { error } = await supabase.from("flo_memory").insert({
    client_id: opt(form.get("client_id")), kind,
    title: String(form.get("title") ?? "").trim(), details: String(form.get("details") ?? "").trim(),
    channel: opt(form.get("channel")),
    tags: String(form.get("tags") ?? "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 20),
    happened_on: opt(form.get("happened_on")) ?? undefined,
    expected: opt(form.get("expected")), review_on: opt(form.get("review_on")),
    metric: metricFrom(form),
  });
  if (error) back(`?err=${encodeURIComponent(error.code === "42501" ? "Admins only." : error.message)}`);
  revalidatePath("/memory");
  back(`?msg=Saved${form.get("client_id") ? `&client=${form.get("client_id")}` : ""}`);
}

export async function recordResult(form: FormData) {
  const { supabase } = await requireUser();
  const verdict = String(form.get("verdict"));
  if (!VERDICTS.includes(verdict)) back("?err=Pick+a+verdict");
  const { error } = await supabase.from("flo_memory")
    .update({ verdict, result: opt(form.get("result")), ...(opt(form.get("why")) ? { details: String(form.get("why")).trim(), why_pending: false } : {}) }).eq("id", String(form.get("id")));
  if (error) back(`?err=${encodeURIComponent(error.message)}`);
  revalidatePath("/memory");
  back("?msg=Result+saved");
}

export async function deleteMemory(form: FormData) {
  const { supabase } = await requireUser();
  await supabase.from("flo_memory").delete().eq("id", String(form.get("id")));
  revalidatePath("/memory");
  back("?msg=Deleted");
}
