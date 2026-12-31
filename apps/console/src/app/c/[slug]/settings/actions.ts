"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/access";
import { alertEmailError } from "@/lib/alert-error";
import { inviteEmailError } from "@/lib/invite-email";
import { alertsConfigured, sendAlert } from "@/lib/send-alert";
import { sendInviteEmail } from "@/lib/send-invite";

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
  const failed = await sendInviteEmail(email);
  if (failed) return { error: inviteEmailError(failed.code, email) };
  return { ok: `Invite email sent to ${email}.` };
}

export async function resendInvite(_: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await requireUser();
  // RLS: only staff of this client can read its invitations, so only they can resend one.
  const { data } = await supabase.from("client_invitations").select("email")
    .eq("id", String(form.get("invitation"))).is("accepted_at", null).maybeSingle();
  if (!data) return { error: "That invite was already used or cancelled." };
  const failed = await sendInviteEmail(data.email);
  if (failed) return { error: inviteEmailError(failed.code, data.email) };
  return { ok: "Sent." };
}

/** Flo Media admins only. Goes to the address set in Vercel, never one from the browser. */
export async function sendTestAlert(): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const { data: admin } = await supabase.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!admin) return { error: "Only Flo Media admins can send a test email." };
  if (!alertsConfigured()) return { error: "Problem emails aren't set up. Add ALERT_SMTP_USER and ALERT_SMTP_PASSWORD in Vercel, then redeploy." };
  try {
    await sendAlert({
      subject: "FLO.OS: test email",
      text: "This is a test from FLO.OS. Nothing is wrong.\n\nProblem emails can reach you. You'll get one only on mornings when something needs attention.\n",
    });
  } catch (e) {
    const code = (e as { code?: string }).code;
    console.error("test alert email failed:", code ?? "unknown");
    return { error: alertEmailError(code) };
  }
  return { ok: "Sent. Check your inbox, and spam if it isn't there in a minute." };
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
