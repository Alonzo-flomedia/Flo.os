"use server";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { getClientContext, requireUser } from "@/lib/access";
import { crawlAndStore } from "@/lib/collector";

/** Starts a crawl in the background (after the response). Any member may ask; at most one
 * per 10 minutes per client. Access is checked through RLS before the server stores anything. */
export async function crawlNow(form: FormData) {
  const slug = String(form.get("slug"));
  const { client } = await getClientContext(slug);       // 404s for other tenants
  if (!client.website_url) redirect(`/c/${slug}/website?msg=no_url`);
  const { supabase } = await requireUser();
  const { data: last } = await supabase.from("website_crawls").select("finished_at")
    .eq("client_id", client.id).order("finished_at", { ascending: false }).limit(1).maybeSingle();
  if (last && Date.now() - Date.parse(last.finished_at) < 10 * 60_000) redirect(`/c/${slug}/website?msg=recent`);
  after(() => crawlAndStore(client.id, client.website_url!, "manual").catch(() => undefined));
  redirect(`/c/${slug}/website?msg=started`);
}

export async function setWebsite(form: FormData) {
  const slug = String(form.get("slug"));
  const { client } = await getClientContext(slug);
  const { supabase } = await requireUser();
  let url = String(form.get("website_url") ?? "").trim();
  if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
  const { error } = await supabase.rpc("update_client_settings", {
    p_client: client.id, p_name: client.name, p_timezone: client.business_timezone, p_trades: client.trades,
    p_zips: client.service_zips, p_budget: client.monthly_budget_cap, p_website: url,
  });
  if (error) redirect(`/c/${slug}/website?msg=${error.code === "42501" ? "denied" : "bad_url"}`);
  after(() => crawlAndStore(client.id, url, "manual").catch(() => undefined));
  redirect(`/c/${slug}/website?msg=started`);
}
