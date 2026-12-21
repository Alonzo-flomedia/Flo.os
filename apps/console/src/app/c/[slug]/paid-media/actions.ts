"use server";
import { redirect } from "next/navigation";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { collectFor } from "@/lib/collect-now";
import { seal, unseal } from "@/lib/crypto";
import { revoke } from "@/lib/google";
import { listMetaAccounts } from "@/lib/meta";

const page = (form: FormData, error?: string): never =>
  redirect(`/c/${encodeURIComponent(String(form.get("slug")))}/paid-media${error ? `?error=${error}` : ""}`);

const failCode = (e: { code?: string } | null) => (e?.code === "23505" ? "taken" : e?.code === "42501" ? "denied" : "save");

/** First account choice for a pending Google Ads or Meta connection. */
export async function chooseAdsAccount(form: FormData) {
  const { supabase } = await requireUser();
  const connection = String(form.get("connection"));
  const { error } = await supabase.rpc("select_connection_account", {
    p_connection: connection, p_account: String(form.get("account") ?? ""),
  });
  if (error) page(form, failCode(error));
  try { await collectFor(connection); } catch { /* shown on the card via last_error */ }
  page(form);
}

/** Another ad account with the same Google login or Meta key. */
export async function addAdsAccount(form: FormData) {
  const { supabase } = await requireUser();
  const fn = form.get("provider") === "meta_ads" ? "add_meta_ads_account" : "add_google_ads_account";
  const { data, error } = await supabase.rpc(fn, {
    p_connection: String(form.get("connection")), p_account: String(form.get("account") ?? ""),
  });
  if (error || typeof data !== "string") page(form, failCode(error));
  try { await collectFor(data as string); } catch { /* shown on the card via last_error */ }
  page(form);
}

/** Staff paste a Meta system user key. It's checked with Meta, encrypted here, and only the
 * ciphertext reaches the database. */
export async function connectMeta(form: FormData) {
  const { client, role } = await getClientContext(String(form.get("slug")));
  if (!canOperate(role)) page(form, "denied");
  const key = String(form.get("key") ?? "").trim();
  if (key.length < 20 || /\s/.test(key)) page(form, "meta_key");
  let accounts;
  try { accounts = await listMetaAccounts(key); } catch { page(form, "meta_key"); }
  if (!accounts || accounts.length === 0) page(form, "meta_none");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("connect_meta_key", { p_client: client.id, p_ciphertext: seal(key) });
  if (error) page(form, failCode(error));
  page(form);
}

export async function refreshAds(form: FormData) {
  try { await collectFor(String(form.get("connection"))); } catch { /* recorded as last_error */ }
  page(form);
}

export async function disconnectAds(form: FormData) {
  const { supabase } = await requireUser();
  const connection = String(form.get("connection"));
  const { data: conn } = await supabase.from("connections").select("provider").eq("id", connection).maybeSingle();
  const { data, error } = await supabase.rpc("disconnect_connection", { p_connection: connection });
  if (error) page(form, "save");
  // Google logins are revoked once no other account uses them. Meta keys are removed from
  // FLO.OS; the key itself is managed (and can be deleted) in Meta Business settings.
  if (conn?.provider === "google_ads" && typeof data === "string") {
    try { await revoke(unseal(data)); } catch { /* token already gone */ }
  }
  page(form);
}
