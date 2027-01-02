"use server";
import { revalidateTag } from "next/cache";
import { redirect } from "next/navigation";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { previewLink } from "@/lib/base44";
import { aiReady } from "@/lib/openrouter";
import { pagePath } from "@/lib/page-engine";
import { startStep } from "@/lib/page-run";
import { cachedSiteInfo } from "@/lib/page-store";
import { applyEdit, base44Ready, base44Token, type SiteEditRow } from "@/lib/site-edits";

const go = (slug: string, msg: string, id?: number): never =>
  redirect(`/c/${slug}/website/pages${id ? `/${id}` : ""}?msg=${msg}`);

async function staffOnly(form: FormData) {
  const slug = String(form.get("slug"));
  const { client, role } = await getClientContext(slug);   // 404s for other tenants
  if (!canOperate(role)) go(slug, "denied");
  const { supabase } = await requireUser();
  return { slug, client, supabase, id: Number(form.get("id")) || undefined };
}
/** The database's reason for saying no, as a message key. */
const reason = (e: { code?: string; hint?: string | null }) =>
  e.hint && /^[a-z_]+$/.test(e.hint) ? e.hint : e.code === "42501" ? "denied" : e.code === "55000" ? "moved" : "failed";

export async function savePageSettings(form: FormData) {
  const { slug, client, supabase } = await staffOnly(form);
  const { error } = await supabase.rpc("save_page_settings", {
    p_client: client.id, p_facts: String(form.get("facts") ?? "").split("\n"), p_cap: Number(form.get("cap")),
    p_writer: String(form.get("writer")), p_research: String(form.get("research")),
  });
  go(slug, error ? (error.code === "22023" ? "long_fact" : error.code === "23514" ? "bad_settings" : reason(error)) : "saved");
}

export async function generatePage(form: FormData) {
  const { slug, client, supabase } = await staffOnly(form);
  if (!aiReady()) go(slug, "no_key");
  const { data: conn } = await supabase.from("connections").select("id")
    .eq("client_id", client.id).eq("provider", "base44").eq("status", "active").order("created_at").limit(1).maybeSingle();
  if (!conn) go(slug, "not_connected");
  // Names and counties come from the website itself, never from the form.
  const site = await cachedSiteInfo(conn!.id).catch(() => null);
  if (!site) go(slug, "site_failed");
  const [region, city] = String(form.get("city")).split("/");
  const c = site!.cities.find((x) => x.region === region && x.slug === city);
  const s = site!.services.find((x) => x.slug === String(form.get("service")));
  if (!c || !s) go(slug, "pick");
  const path = pagePath({ region, city, service: s!.slug });
  if (site!.pages.some((p) => p.path === path)) go(slug, "exists");
  const { data, error } = await supabase.rpc("start_page_draft", {
    p_client: client.id, p_region: region, p_city: city, p_service: s!.slug, p_city_name: c!.name, p_county: c!.county,
    p_service_name: s!.name, p_note: String(form.get("note") ?? "").slice(0, 2000),
  });
  if (error) go(slug, reason(error));
  await startStep(Number(data)).catch(() => undefined);   // if it didn't start, the page offers "Continue"
  go(slug, "started", Number(data));
}

/** Change (with a note), retry or discard. */
export async function decideDraft(form: FormData) {
  const { slug, supabase, id } = await staffOnly(form);
  const action = String(form.get("action"));
  if ((action === "change" || action === "retry") && !aiReady()) go(slug, "no_key", id);
  const { error } = await supabase.rpc("decide_page_draft", { p_draft: id, p_action: action, p_note: String(form.get("note") ?? "") });
  if (error) go(slug, reason(error), id);
  if (action === "discard") go(slug, "discarded");
  await startStep(id!).catch(() => undefined);
  go(slug, action === "change" ? "changing" : "started", id);
}

/** Approves the page: puts it in the website's editor and builds the site. Nothing goes live. */
export async function sendDraft(form: FormData) {
  const { slug, client, supabase, id } = await staffOnly(form);
  const { data: d } = await supabase.from("page_drafts").select("connection_id").eq("id", id).eq("client_id", client.id).maybeSingle();
  if (!d) go(slug, "moved");
  if (await base44Ready(d!.connection_id)) go(slug, "busy", id);
  const { data: fix, error } = await supabase.rpc("send_page_draft", { p_draft: id, p_reviewed: form.get("reviewed") === "yes" });
  if (error) go(slug, reason(error), id);
  const { data: rows, error: e2 } = await supabase.rpc("decide_site_edit", { p_edit: fix, p_action: "approve" });
  if (e2) go(slug, "waiting", id);
  await applyEdit((rows as SiteEditRow[])[0]);
  revalidateTag(`site-info:${d!.connection_id}`);
  go(slug, "sent", id);
}

/** Opens the page itself in Base44's preview (single-use sign-in link). */
export async function previewDraft(form: FormData) {
  const { slug, client, supabase, id } = await staffOnly(form);
  const { data: d } = await supabase.from("page_drafts").select("connection_id, region, city, service")
    .eq("id", id).eq("client_id", client.id).maybeSingle();
  if (!d) go(slug, "moved");
  let url: string;
  try {
    const { appId, token } = await base44Token(d!.connection_id);
    url = await previewLink(token, appId, pagePath(d!));
  } catch {
    return go(slug, "preview_failed", id);
  }
  redirect(url);
}
