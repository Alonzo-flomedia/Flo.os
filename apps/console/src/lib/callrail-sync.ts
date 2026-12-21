import "server-only";
import { unseal } from "./crypto";
import { schedulerDb, schedulerSecret } from "./collector";
import { fetchCalls, mapCall } from "./callrail";
import { dayIn, shiftDay } from "./time";

export type CallRailTarget = {
  connection_id: string; client_id: string; external_account_id: string; ciphertext: string;
  time_zone: string; has_history: boolean;
};

// First sync: the last 12 months. After that, the last 30 days are re-read every night,
// because CallRail fills in lead status, value and attribution after the call.
const BACKFILL_DAYS = 365, REFRESH_DAYS = 30;

export async function callrailTargets(clientId?: string): Promise<CallRailTarget[]> {
  const { data, error } = await schedulerDb().rpc("scheduler_callrail_targets", {
    p_secret: schedulerSecret(), ...(clientId ? { p_client: clientId } : {}),
  });
  if (error) throw new Error(error.message);
  return (data ?? []) as CallRailTarget[];
}

export async function syncCallRail(t: CallRailTarget) {
  const db = schedulerDb();
  const secret = schedulerSecret();
  try {
    const to = dayIn(new Date(), t.time_zone);
    const from = shiftDay(to, -(t.has_history ? REFRESH_DAYS : BACKFILL_DAYS));
    const calls = (await fetchCalls(unseal(t.ciphertext), t.external_account_id, from, to, t.time_zone)).map(mapCall);
    const { data, error } = await db.rpc("store_callrail_calls", {
      p_connection: t.connection_id, p_calls: calls, p_from: from, p_to: to, p_secret: secret,
    });
    if (error) throw new Error(`store failed: ${error.message}`);
    return { calls: calls.length, written: Number(data ?? 0) };
  } catch (e) {
    const message = e instanceof Error ? e.message : "CallRail sync failed";
    await db.rpc("record_callrail_failure", { p_connection: t.connection_id, p_error: message, p_secret: secret });
    throw e;
  }
}
