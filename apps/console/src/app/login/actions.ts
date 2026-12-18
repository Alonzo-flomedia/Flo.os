"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

type State = { error?: string; sent?: string } | undefined;

export async function signIn(_prev: State, form: FormData): Promise<State> {
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email) return { error: "Enter your email." };

  const supabase = await createClient();

  if (form.get("mode") === "link") {
    const h = await headers();
    const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
    // Creates the account on first use; access still requires an invitation or membership.
    const { error } = await supabase.auth.signInWithOtp({
      email, options: { emailRedirectTo: `${origin}/auth/callback`, shouldCreateUser: true },
    });
    if (error) return { error: "Couldn't send the link. Wait a minute and try again." };
    return { sent: `Check ${email} for a sign-in link.` };
  }

  if (!password) return { error: "Enter your password, or use \"Email me a sign-in link\"." };
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  // Generic message: don't reveal whether the account exists.
  if (error) return { error: "Sign-in failed. Check your email and password." };
  await supabase.rpc("claim_invitations");
  redirect("/");
}
