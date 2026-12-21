import "server-only";
import { unseal } from "./crypto";
import { schedulerDb, schedulerSecret } from "./collector";
import { DEFAULT_SETTINGS, fetchAllJobs, mapJobs, type CrmSettings, type JobGroup } from "./jobtread";

export type CrmTarget = {
  connection_id: string; client_id: string; provider: "jobtread"; external_account_id: string;
  ciphertext: string; settings: Partial<CrmSettings>; job_groups: JobGroup[];
};

export async function crmTargets(clientId?: string): Promise<CrmTarget[]> {
  const { data, error } = await schedulerDb().rpc("scheduler_crm_targets", {
    p_secret: schedulerSecret(), ...(clientId ? { p_client: clientId } : {}),
  });
  if (error) throw new Error(error.message);
  return (data ?? []) as CrmTarget[];
}

/** Reads every job from the CRM and replaces the client's CRM-synced leads with them. */
export async function syncCrm(t: CrmTarget) {
  const db = schedulerDb();
  const secret = schedulerSecret();
  try {
    const settings: CrmSettings = {
      ...DEFAULT_SETTINGS, ...t.settings,
      stage_map: t.settings.stage_map ?? {},
      estimate_doc_names: t.settings.estimate_doc_names?.length ? t.settings.estimate_doc_names : DEFAULT_SETTINGS.estimate_doc_names,
      not_splits: t.settings.not_splits ?? [],
    };
    const jobs = await fetchAllJobs(unseal(t.ciphertext), t.external_account_id, settings);
    const { leads, report } = mapJobs(jobs, settings, t.job_groups ?? []);
    const { data, error } = await db.rpc("store_crm_jobs", {
      p_connection: t.connection_id, p_jobs: leads, p_report: report, p_secret: secret,
    });
    if (error) throw new Error(`store failed: ${error.message}`);
    return { written: Number(data ?? 0), ...report };
  } catch (e) {
    const message = e instanceof Error ? e.message : "CRM sync failed";
    await db.rpc("record_crm_failure", { p_connection: t.connection_id, p_error: message, p_secret: secret });
    throw e;
  }
}
