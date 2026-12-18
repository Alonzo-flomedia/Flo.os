"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/access";

export type FormState = { ok?: string; error?: string } | undefined;

const list = (v: FormDataEntryValue | null) =>
  String(v ?? "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

export async function saveSettings(_: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await requireUser();
  const budgetRaw = String(form.get("budget") ?? "").replace(/[$,\s]/g, "");
  const budget = budgetRaw === "" ? null : Number(budgetRaw);
  if (budget !== null && (!Number.isFinite(budget) || budget < 0)) return { error: "Budget must be a positive number." };
  let website = String(form.get("website_url") ?? "").trim();
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;
  const { error } = await supabase.rpc("update_client_settings", {
    p_client: String(form.get("client")), p_name: String(form.get("name") ?? ""),
    p_timezone: String(form.get("timezone") ?? ""), p_trades: list(form.get("trades")),
    p_zips: list(form.get("zips")), p_budget: budget, p_website: website,
  });
  if (error) return { error: error.code === "42501" ? "You don't have permission to change settings."
    : error.code === "23514" ? "Website must look like https://example.com" : error.message };
  revalidatePath(`/c/${String(form.get("slug"))}`, "layout");
  return { ok: "Saved." };
}

export async function invite(_: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await requireUser();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "Enter a valid email address." };
  const { error } = await supabase.rpc("invite_to_client", {
    p_client: String(form.get("client")), p_email: email, p_role: String(form.get("role")),
  });
  if (error) return { error: error.code === "42501" ? error.message.replace(/^.*?: /, "") || "Not allowed." : error.message };
  revalidatePath(`/c/${String(form.get("slug"))}/settings`);
  return { ok: `Invited ${email}. Tell them to sign in at the FLO.OS login page with "Email me a sign-in link".` };
}

export async function revokeInvite(form: FormData) {
  const { supabase } = await requireUser();
  await supabase.rpc("revoke_invitation", { p_invitation: String(form.get("invitation")) });
  revalidatePath(`/c/${String(form.get("slug"))}/settings`);
}

export async function removeMember(form: FormData) {
  const { supabase } = await requireUser();
  // RLS: only Flo Media admins may delete memberships.
  await supabase.from("memberships").delete().eq("id", String(form.get("membership")));
  revalidatePath(`/c/${String(form.get("slug"))}/settings`);
}
