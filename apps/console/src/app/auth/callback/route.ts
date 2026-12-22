import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// Lands here from the emailed sign-in link, then turns any invitations into access.
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const supabase = await createClient();
  const code = p.get("code"), tokenHash = p.get("token_hash"), type = p.get("type") as EmailOtpType | null;

  // Invite links carry the session after the "#", which never reaches the server. Browsers keep
  // that part across a redirect, so /auth/accept can read it.
  if (!code && !tokenHash && !p.get("error")) return NextResponse.redirect(new URL("/auth/accept", req.url));

  const { error } = code
    ? await supabase.auth.exchangeCodeForSession(code)
    : tokenHash && type
      ? await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
      : { error: new Error("missing code") };
  if (error) return NextResponse.redirect(new URL("/login?expired=1", req.url));

  await supabase.rpc("claim_invitations");
  return NextResponse.redirect(new URL("/", req.url));
}
