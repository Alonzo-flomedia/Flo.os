"use server";
import { createClient } from "@/lib/supabase/server";

/** Stores the invite link's session and claims open invitations. False when the link is no good. */
export async function acceptSession(accessToken: string, refreshToken: string): Promise<boolean> {
  const supabase = await createClient();
  // setSession checks the token with Supabase before storing it.
  const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
  if (error) return false;
  await supabase.rpc("claim_invitations");
  return true;
}
