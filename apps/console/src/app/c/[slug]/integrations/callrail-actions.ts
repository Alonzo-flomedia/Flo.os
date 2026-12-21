"use server";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { seal } from "@/lib/crypto";
import { accountRef, listCompanies, type CrCompany } from "@/lib/callrail";
import { callrailTargets, syncCallRail } from "@/lib/callrail-sync";

const back = (slug: string, msg: string): never => redirect(`/c/${slug}/integrations?callrail=${msg}#callrail`);

async function staffOnly(form: FormData) {
  const slug = String(form.get("slug"));
  const { client, role } = await getClientContext(slug);   // 404s for other tenants
  if (!canOperate(role)) back(slug, "denied");
  return { slug, client };
}

function syncInBackground(clientId: string) {
  after(async () => {
    for (const t of await callrailTargets(clientId)) await syncCallRail(t).catch(() => undefined);
  });
}

export type ConnectState = { error?: string; companies?: { ref: string; label: string }[] };

/** Staff paste a CallRail API key. It is checked with CallRail, encrypted here, and only the
 * ciphertext reaches the database. If the key sees several companies, staff pick one first. */
export async function connectCallRail(_prev: ConnectState, form: FormData): Promise<ConnectState> {
  const { slug, client } = await staffOnly(form);
  const key = String(form.get("api_key") ?? "").trim();
  if (key.length < 10) return { error: "Paste the API key first." };

  let companies: CrCompany[];
  try { companies = await listCompanies(key); }
  catch { return { error: "CallRail didn't accept that key. Check it and try again." }; }
  if (companies.length === 0) return { error: "That key can't see any active CallRail company." };

  const pick = String(form.get("company") ?? "");
  const chosen = companies.length === 1 ? companies[0] : companies.find((c) => accountRef(c) === pick);
  if (!chosen) {
    const accounts = new Set(companies.map((c) => c.account_id)).size;
    return {
      companies: companies.map((c) => ({ ref: accountRef(c), label: accounts > 1 ? `${c.name} (${c.account_name})` : c.name })),
    };
  }

  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("connect_api_key", {
    p_client: client.id, p_provider: "callrail", p_account: accountRef(chosen), p_ciphertext: seal(key),
  });
  if (error) return { error: error.code === "42501" ? "Only Flo Media staff can connect CallRail." : "That didn't work. Try again." };
  syncInBackground(client.id);
  return back(slug, "connected");
}

/** Runs a sync now (at most once per 5 minutes per client). */
export async function syncCallRailNow(form: FormData) {
  const { slug, client } = await staffOnly(form);
  const { supabase } = await requireUser();
  const { data: conn } = await supabase.from("connections").select("last_synced_at")
    .eq("client_id", client.id).eq("provider", "callrail").maybeSingle();
  if (conn?.last_synced_at && Date.now() - Date.parse(conn.last_synced_at) < 5 * 60_000) back(slug, "recent");
  syncInBackground(client.id);
  back(slug, "started");
}

/** Removes the stored key. Calls already synced stay. */
export async function disconnectCallRail(form: FormData) {
  const { slug } = await staffOnly(form);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("disconnect_connection", { p_connection: String(form.get("connection")) });
  back(slug, error ? "failed" : "disconnected");
}
