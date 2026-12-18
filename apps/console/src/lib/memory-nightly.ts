import { schedulerDb, schedulerSecret } from "@/lib/collector";

// Measures due expectations (suggesting a verdict) and records notable changes as observations.
export async function memoryNightly(): Promise<unknown> {
  const { data, error } = await schedulerDb().rpc("scheduler_memory_nightly", { p_secret: schedulerSecret() });
  if (error) throw new Error(error.message);
  return data;
}
