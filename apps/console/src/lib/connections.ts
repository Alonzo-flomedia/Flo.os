import "server-only";
import type { createClient } from "./supabase/server";
import { unseal } from "./crypto";
import { accessToken, type GoogleProvider } from "./google";

type DB = Awaited<ReturnType<typeof createClient>>;

export type ConnRow = {
  id: string; provider: GoogleProvider; external_account_id: string;
  status: "pending" | "active" | "error" | "disabled"; last_synced_at: string | null; last_error: string | null;
};

export async function googleConnections(db: DB, clientId: string, providers: GoogleProvider[] = ["search_console", "ga4"]) {
  const { data, error } = await db.from("connections")
    .select("id, provider, external_account_id, status, last_synced_at, last_error")
    .eq("client_id", clientId).in("provider", providers);
  if (error) throw new Error(error.message);
  return new Map((data as ConnRow[]).map((c) => [c.provider, c]));
}

/** Fresh Google access token for a connection the caller may view (checked in Postgres). */
export async function tokenFor(db: DB, connectionId: string) {
  const { data, error } = await db.rpc("connection_ciphertext", { p_connection: connectionId });
  if (error || typeof data !== "string") throw new Error("Connection token unavailable");
  return accessToken(unseal(data));
}
