"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/access";
import { unseal } from "@/lib/crypto";
import { revoke } from "@/lib/google";

export async function chooseAccount(form: FormData) {
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("select_connection_account", {
    p_connection: String(form.get("connection")),
    p_account: String(form.get("account") ?? ""),
  });
  if (error) throw new Error("Couldn't save that choice.");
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
