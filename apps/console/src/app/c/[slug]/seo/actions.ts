"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/access";
import { collectFor } from "@/lib/collect-now";
import { unseal } from "@/lib/crypto";
import { revoke } from "@/lib/google";

export async function chooseAccount(form: FormData) {
  const { supabase } = await requireUser();
  const connection = String(form.get("connection"));
  const { error } = await supabase.rpc("select_connection_account", {
    p_connection: connection, p_account: String(form.get("account") ?? ""),
  });
  if (error) throw new Error("Couldn't save that choice.");
  try { await collectFor(connection); } catch { /* shown on the card via last_error */ }
  revalidatePath(`/c/${String(form.get("slug"))}/seo`);
}

export async function refresh(form: FormData) {
  try { await collectFor(String(form.get("connection"))); } catch { /* recorded as last_error */ }
  revalidatePath(`/c/${String(form.get("slug"))}/seo`);
}

export async function disconnect(form: FormData) {
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("disconnect_connection", {
    p_connection: String(form.get("connection")),
  });
  if (error) throw new Error("Couldn't disconnect.");
  if (typeof data === "string") {
    try { await revoke(unseal(data)); } catch { /* token already gone or key rotated */ }
  }
  revalidatePath(`/c/${String(form.get("slug"))}/seo`);
}

// ---------------------------------------------------------------------------
// Google Business Profile: each location is its own connection.
// ---------------------------------------------------------------------------
const back = (form: FormData, error?: string): never =>
  redirect(`/c/${encodeURIComponent(String(form.get("slug")))}/seo${error ? `?error=${error}` : ""}#business-profile`);
const failCode = (e: { code?: string } | null) => (e?.code === "23505" ? "taken" : e?.code === "42501" ? "denied" : "save");

/** First location choice for a pending Business Profile connection. */
export async function chooseLocation(form: FormData) {
  const { supabase } = await requireUser();
  const connection = String(form.get("connection"));
  const { error } = await supabase.rpc("select_connection_account", {
    p_connection: connection, p_account: String(form.get("account") ?? ""),
  });
  if (error) back(form, failCode(error));
  try { await collectFor(connection); } catch { /* shown on the card via last_error */ }
  back(form);
}

/** Another location with the same Google login. */
export async function addLocation(form: FormData) {
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("add_gbp_location", {
    p_connection: String(form.get("connection")), p_account: String(form.get("account") ?? ""),
  });
  if (error || typeof data !== "string") back(form, failCode(error));
  try { await collectFor(data as string); } catch { /* shown on the card via last_error */ }
  back(form);
}
