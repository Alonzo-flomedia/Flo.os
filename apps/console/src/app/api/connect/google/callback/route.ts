import { NextResponse, type NextRequest } from "next/server";
import { requireUser } from "@/lib/access";
import { seal } from "@/lib/crypto";
import { callbackPath, emailFromIdToken, exchangeCode, GOOGLE_SCOPES, isGoogleProvider, providerPage, revoke } from "@/lib/google";

export const dynamic = "force-dynamic";

type Pending = { state: string; verifier: string; clientId: string; slug: string; provider: string };

export async function GET(req: NextRequest) {
  let pending: Pending | null = null;
  try { pending = JSON.parse(req.cookies.get("flo_oauth")?.value ?? "null"); } catch { pending = null; }

  const done = (err?: string) => {
    const path = pending ? `/c/${encodeURIComponent(pending.slug)}/${providerPage(pending.provider)}` : "/";
    const res = NextResponse.redirect(new URL(`${path}${err ? `?error=${err}` : ""}`, req.url));
    res.cookies.set("flo_oauth", "", { path: "/api/connect/google", maxAge: 0 });
    return res;
  };

  const p = req.nextUrl.searchParams;
  if (!pending || !isGoogleProvider(pending.provider) || p.get("state") !== pending.state) return done("state");
  if (p.get("error")) return done(p.get("error") === "access_denied" ? "denied" : "google");
  const code = p.get("code");
  if (!code) return done("google");

  const { supabase } = await requireUser();
  let tokens;
  try {
    tokens = await exchangeCode(code, new URL(callbackPath, req.url).toString(), pending.verifier);
  } catch {
    return done("google");
  }
  const scope = GOOGLE_SCOPES[pending.provider];
  if (!tokens.refresh_token) return done("no_refresh");
  if (tokens.scope && !tokens.scope.split(" ").includes(scope)) {
    await revoke(tokens.refresh_token);
    return done("scope");
  }

  const { error } = await supabase.rpc("connect_oauth", {
    p_client: pending.clientId,
    p_provider: pending.provider,
    p_ciphertext: seal(tokens.refresh_token),
    p_account_email: emailFromIdToken(tokens.id_token),
    p_scopes: scope,
  });
  if (error) {
    await revoke(tokens.refresh_token);
    return done("save");
  }
  return done();
}
