"use server";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { seal } from "@/lib/crypto";
import { verifyGrant } from "@/lib/jobtread";
import { crmTargets, syncCrm } from "@/lib/crm-sync";

const back = (slug: string, msg: string): never => redirect(`/c/${slug}/integrations?crm=${msg}#crm`);

async function staffOnly(form: FormData) {
  const slug = String(form.get("slug"));
  const { client, role } = await getClientContext(slug);   // 404s for other tenants
  if (!canOperate(role)) back(slug, "denied");
  return { slug, client };
}

function syncInBackground(clientId: string) {
  after(async () => {
    for (const t of await crmTargets(clientId)) await syncCrm(t).catch(() => undefined);
  });
}

/** Staff paste a JobTread grant key. It is checked with JobTread, encrypted here, and only
 * the ciphertext reaches the database. The key itself is never logged or shown again. */
export async function connectCrm(form: FormData) {
  const { slug, client } = await staffOnly(form);
  const key = String(form.get("grant_key") ?? "").trim();
  if (key.length < 10) back(slug, "no_key");
  let org: { id: string; name: string };
  try { org = await verifyGrant(key); } catch { return back(slug, "bad_key"); }
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("connect_api_key", {
    p_client: client.id, p_provider: "jobtread", p_account: org.id, p_ciphertext: seal(key),
  });
  if (error) back(slug, error.code === "42501" ? "denied" : "failed");
  syncInBackground(client.id);
  back(slug, "connected");
}

/** Runs a sync now (at most once per 5 minutes per client). */
export async function syncCrmNow(form: FormData) {
  const { slug, client } = await staffOnly(form);
  const { supabase } = await requireUser();
  const { data: conn } = await supabase.from("connections").select("last_synced_at")
    .eq("client_id", client.id).eq("provider", "jobtread").maybeSingle();
  if (conn?.last_synced_at && Date.now() - Date.parse(conn.last_synced_at) < 5 * 60_000) back(slug, "recent");
  syncInBackground(client.id);
  back(slug, "started");
}

/** Removes the stored key. Leads already synced stay in the ledger. */
export async function disconnectCrm(form: FormData) {
  const { slug } = await staffOnly(form);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("disconnect_connection", { p_connection: String(form.get("connection")) });
  back(slug, error ? "failed" : "disconnected");
}
