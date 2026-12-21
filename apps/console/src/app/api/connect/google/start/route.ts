import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireUser } from "@/lib/access";
import { authUrl, callbackPath, googleConfigured, isGoogleProvider, providerPage } from "@/lib/google";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const slug = req.nextUrl.searchParams.get("client") ?? "";
  const provider = req.nextUrl.searchParams.get("provider");
  const back = (err?: string) =>
    NextResponse.redirect(new URL(`/c/${encodeURIComponent(slug)}/${providerPage(provider ?? "")}${err ? `?error=${err}` : ""}`, req.url));

  if (!isGoogleProvider(provider)) return back("provider");
  if (!googleConfigured()) return back("not_configured");

  // RLS decides: a slug the caller can't see looks like a missing one.
  const { supabase } = await requireUser();
  const { data: client } = await supabase.from("clients").select("id, slug").eq("slug", slug).maybeSingle();
  if (!client) return new NextResponse("Not found", { status: 404 });

  const state = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const redirectUri = new URL(callbackPath, req.url).toString();

  const res = NextResponse.redirect(authUrl({ redirectUri, state, challenge, provider }));
  res.cookies.set("flo_oauth", JSON.stringify({ state, verifier, clientId: client.id, slug, provider }), {
    httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:",
    path: "/api/connect/google", maxAge: 600,
  });
  return res;
}
