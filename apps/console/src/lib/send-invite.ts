import "server-only";
import { headers } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { supabaseEnv } from "./supabase/env";

/** Emails a sign-in link to someone staff just invited. Returns the error, if any.
 * Uses its own cookie-less "implicit" client: the normal (PKCE) link only opens in the browser
 * that asked for it, and here that browser belongs to the inviter, not the invited person. */
export async function sendInviteEmail(email: string) {
  const { url, anonKey } = supabaseEnv();
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const auth = createClient(url, anonKey, {
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }).auth;
  const { error } = await auth.signInWithOtp({
    email, options: { emailRedirectTo: `${origin}/auth/callback`, shouldCreateUser: true },
  });
  return error;
}
