import "server-only";
import { requireUser } from "./access";
import { collect } from "./collector";
import { isGoogleProvider } from "./google";

const TABLE = {
  search_console: "search_console_daily", ga4: "ga4_daily", google_ads: "google_ads_daily", meta_ads: "meta_ads_daily",
  google_business_profile: "gbp_daily",
} as const;
const collectable = (p: unknown): p is keyof typeof TABLE => isGoogleProvider(p) || p === "meta_ads";

/** Collects now for a Google connection the caller can see. Access is checked by Postgres
 * (connection_ciphertext) before the server uses the scheduler secret to store. */
export async function collectFor(connectionId: string) {
  const { supabase } = await requireUser();
  const [{ data: ct, error }, { data: conn }] = await Promise.all([
    supabase.rpc("connection_ciphertext", { p_connection: connectionId }),
    supabase.from("connections").select("provider, external_account_id").eq("id", connectionId).maybeSingle(),
  ]);
  if (error || typeof ct !== "string" || !conn || !collectable(conn.provider)) {
    throw new Error("Connection not available.");
  }
  const { count } = await supabase.from(TABLE[conn.provider]).select("day", { count: "exact", head: true }).eq("connection_id", connectionId);
  await collect({
    connection_id: connectionId, provider: conn.provider, external_account_id: conn.external_account_id,
    ciphertext: ct, has_history: (count ?? 0) > 0,
  });
}
