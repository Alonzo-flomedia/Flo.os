"use server";
import { redirect } from "next/navigation";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { seal } from "@/lib/crypto";
import { getApp, listCheckpoints, parseAppId } from "@/lib/base44";

const back = (slug: string, msg: string): never => redirect(`/c/${slug}/integrations?base44=${msg}#base44`);

async function staffOnly(form: FormData) {
  const slug = String(form.get("slug"));
  const { client, role } = await getClientContext(slug);   // 404s for other tenants
  if (!canOperate(role)) back(slug, "denied");
  return { slug, client };
}

export type Base44ConnectState = { error?: string };

/** Staff paste a Base44 access token and the app's link or id. The token is checked against that
 * app, encrypted here, and only the ciphertext reaches the database. Nothing on the site changes. */
export async function connectBase44(_prev: Base44ConnectState, form: FormData): Promise<Base44ConnectState> {
  const { slug, client } = await staffOnly(form);
  const token = String(form.get("token") ?? "").trim();
  const appId = parseAppId(String(form.get("app") ?? ""));
  if (token.length < 20) return { error: "Paste the access token first." };
  if (!appId) return { error: "Paste the app's Base44 link (or its 24-character app ID)." };

  try {
    const app = await getApp(token, appId);
    if (app.id !== appId) return { error: "Base44 answered for a different app. Check the link." };
    await listCheckpoints(token, appId, 1);
  } catch {
    return { error: "Base44 didn't accept that token for this app. Check that the token is for this app with Full access." };
  }

  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("connect_api_key", {
    p_client: client.id, p_provider: "base44", p_account: appId, p_ciphertext: seal(token),
  });
  if (error) return { error: error.code === "42501" ? "Only Flo Media staff can connect the website." : "That didn't work. Try again." };
  return back(slug, "connected");
}

/** Removes the stored token. Fixes already made stay on the site and in the history. */
export async function disconnectBase44(form: FormData) {
  const { slug } = await staffOnly(form);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("disconnect_connection", { p_connection: String(form.get("connection")) });
  back(slug, error ? "failed" : "disconnected");
}
