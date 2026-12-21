"use server";
import { redirect } from "next/navigation";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { previewLink } from "@/lib/base44";
import {
  applyEdit, base44Ready, base44Token, publishSite, undoEdit, type SiteEditRow,
} from "@/lib/site-edits";

const back = (slug: string, msg: string, id?: number): never =>
  redirect(`/c/${slug}/website/fixes?msg=${msg}${id ? `#fix-${id}` : ""}`);

async function staffOnly(form: FormData) {
  const slug = String(form.get("slug"));
  const { client, role } = await getClientContext(slug);   // 404s for other tenants
  if (!canOperate(role)) back(slug, "denied");
  const { supabase, user } = await requireUser();
  return { slug, client, supabase, userId: user.id };
}

/** Moves one fix into its next step under the signed-in person's own permission. */
async function decide(form: FormData, action: "approve" | "reject" | "undo" | "reset") {
  const ctx = await staffOnly(form);
  const id = Number(form.get("id"));
  const { data: fix } = await ctx.supabase.from("site_edits").select("connection_id")
    .eq("id", id).eq("client_id", ctx.client.id).maybeSingle();
  if (!fix) back(ctx.slug, "missing");
  if (action === "approve" || action === "undo") {
    const busy = await base44Ready(fix!.connection_id);
    if (busy) back(ctx.slug, "busy", id);
  }
  const { data, error } = await ctx.supabase.rpc("decide_site_edit", { p_edit: id, p_action: action });
  if (error) back(ctx.slug, error.code === "55000" ? "conflict" : error.code === "42501" ? "denied" : "failed", id);
  return { ...ctx, id, row: (data as SiteEditRow[])[0] };
}

export async function approveFix(form: FormData) {
  const { slug, id, row } = await decide(form, "approve");
  await applyEdit(row);
  back(slug, "applied", id);
}

export async function rejectFix(form: FormData) {
  const { slug, id } = await decide(form, "reject");
  back(slug, "rejected", id);
}

export async function undoFix(form: FormData) {
  const { slug, id, row, userId } = await decide(form, "undo");
  await undoEdit(row, userId);
  back(slug, "undone", id);
}

/** For a step that never reported back (older than 10 minutes). */
export async function resetFix(form: FormData) {
  const { slug, id } = await decide(form, "reset");
  back(slug, "reset", id);
}

/** Publishes the site: every applied fix goes live together. */
export async function publishFixes(form: FormData) {
  const { slug, client, supabase, userId } = await staffOnly(form);
  const { data: conn } = await supabase.from("connections").select("id")
    .eq("client_id", client.id).eq("provider", "base44").eq("status", "active").limit(1).maybeSingle();
  if (!conn) back(slug, "not_connected");
  const busy = await base44Ready(conn!.id);
  if (busy) back(slug, "busy");
  const { data, error } = await supabase.rpc("publish_site_edits", { p_client: client.id });
  if (error) back(slug, error.code === "55000" ? "conflict" : "failed");
  const rows = (data ?? []) as { id: number; connection_id: string }[];
  if (rows.length === 0) back(slug, "nothing");
  await publishSite(rows.map((r) => r.id), rows[0].connection_id, userId);
  back(slug, "published");
}

/** Opens Base44's preview of the editor's current version (single-use sign-in link). */
export async function previewSite(form: FormData) {
  const { slug, client, supabase } = await staffOnly(form);
  const { data: conn } = await supabase.from("connections").select("id")
    .eq("client_id", client.id).eq("provider", "base44").eq("status", "active").limit(1).maybeSingle();
  if (!conn) back(slug, "not_connected");
  let url: string;
  try {
    const { appId, token } = await base44Token(conn!.id);
    url = await previewLink(token, appId);
  } catch {
    return back(slug, "preview_failed");
  }
  redirect(url);
}
