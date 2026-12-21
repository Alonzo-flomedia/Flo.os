"use server";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/access";
import { collectFor } from "@/lib/collect-now";
import { unseal } from "@/lib/crypto";
import { revoke } from "@/lib/google";

const page = (form: FormData, error?: string) =>
  redirect(`/c/${encodeURIComponent(String(form.get("slug")))}/paid-media${error ? `?error=${error}` : ""}`);

const failCode = (e: { code?: string } | null) => (e?.code === "23505" ? "taken" : "save");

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

export async function addAdsAccount(form: FormData) {
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("add_google_ads_account", {
    p_connection: String(form.get("connection")), p_account: String(form.get("account") ?? ""),
  });
  if (error || typeof data !== "string") page(form, failCode(error));
  try { await collectFor(data as string); } catch { /* shown on the card via last_error */ }
  page(form);
}

export async function refreshAds(form: FormData) {
  try { await collectFor(String(form.get("connection"))); } catch { /* recorded as last_error */ }
  page(form);
}

export async function disconnectAds(form: FormData) {
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("disconnect_connection", { p_connection: String(form.get("connection")) });
  if (error) page(form, "save");
  // Only returned when no other ad account still uses this Google login.
  if (typeof data === "string") {
    try { await revoke(unseal(data)); } catch { /* token already gone */ }
  }
  page(form);
}
