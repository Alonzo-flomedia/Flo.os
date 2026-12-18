"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/access";
import { collect } from "@/lib/collector";
import { unseal } from "@/lib/crypto";
import { revoke, isGoogleProvider } from "@/lib/google";

/** Collects now for a connection the caller can see. Access is checked by Postgres
 * (connection_ciphertext) before the server uses the scheduler secret to store. */
async function collectFor(connectionId: string) {
  const { supabase } = await requireUser();
  const [{ data: ct, error }, { data: conn }] = await Promise.all([
    supabase.rpc("connection_ciphertext", { p_connection: connectionId }),
    supabase.from("connections").select("provider, external_account_id").eq("id", connectionId).maybeSingle(),
  ]);
  if (error || typeof ct !== "string" || !conn || !isGoogleProvider(conn.provider)) {
    throw new Error("Connection not available.");
  }
  const table = conn.provider === "search_console" ? "search_console_daily" : "ga4_daily";
  const { count } = await supabase.from(table).select("day", { count: "exact", head: true }).eq("connection_id", connectionId);
  await collect({
    connection_id: connectionId, provider: conn.provider, external_account_id: conn.external_account_id,
    ciphertext: ct, has_history: (count ?? 0) > 0,
  });
}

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
