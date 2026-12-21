import "server-only";
import { unseal } from "./crypto";
import { schedulerDb, schedulerSecret } from "./collector";
import {
  Base44Error, createCheckpoint, deploy, editFile, getApp, FLO_PREFIX, type Edit,
} from "./base44";

// Carries out a step a person started in the console (ADR 0008). The database has already moved
// the fix into its transient state (applying / publishing / undoing) under the user's own
// permission; this talks to Base44 and records the outcome with the scheduler secret.

export type SiteEditRow = {
  id: number; client_id: string; connection_id: string; status: string; file_path: string;
  edits: Edit[]; title: string; checkpoint_after: string | null; was_published: boolean;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : "Base44 step failed");

export async function base44Token(connectionId: string) {
  const { data, error } = await schedulerDb().rpc("scheduler_base44_target", {
    p_secret: schedulerSecret(), p_connection: connectionId,
  });
  if (error) throw new Error(error.message);
  const t = (data ?? [])[0] as { app_id: string; ciphertext: string } | undefined;
  if (!t) throw new Error("The website isn't connected to Base44 any more.");
  return { appId: t.app_id, token: unseal(t.ciphertext) };
}

/** Refuses to start while Base44's own AI is building, so the two never write at once. */
export async function base44Ready(connectionId: string): Promise<string | null> {
  try {
    const { appId, token } = await base44Token(connectionId);
    const app = await getApp(token, appId);
    if (app.status?.state === "processing") return "Base44 is busy building the site right now. Try again in a few minutes.";
    return null;
  } catch (e) {
    return msg(e);
  }
}

async function record(p: Record<string, unknown>) {
  const { error } = await schedulerDb().rpc("record_site_edit", { p_secret: schedulerSecret(), ...p });
  if (error) throw new Error(`record failed: ${error.message}`);
}

/** Approved: save a restore point, make the exact text changes, save the result. Nothing is published. */
export async function applyEdit(row: SiteEditRow) {
  let before: string | null = null;
  try {
    const { appId, token } = await base44Token(row.connection_id);
    await editFile(token, appId, row.file_path, row.edits, true);           // all text still there?
    before = (await createCheckpoint(token, appId, `${FLO_PREFIX}: before fix #${row.id}`)).checkpoint_id;
    const done = await editFile(token, appId, row.file_path, row.edits);
    const after = (await createCheckpoint(token, appId, `${FLO_PREFIX} fix #${row.id}: ${row.title}`)).checkpoint_id;
    await record({ p_edit: row.id, p_ok: true, p_checkpoint: after, p_checkpoint_before: before, p_diff: done.diff });
  } catch (e) {
    const text = e instanceof Base44Error && e.status === 400
      ? "The page's current text doesn't match this fix any more (the site changed since it was written). Nothing was changed. Ask for a fresh draft."
      : msg(e);
    await record({ p_edit: row.id, p_ok: false, p_checkpoint_before: before, p_error: text });
  }
}

/** Publish: a fresh restore point of the editor's version goes live, with every applied fix in it. */
export async function publishSite(ids: number[], connectionId: string, userId: string) {
  try {
    const { appId, token } = await base44Token(connectionId);
    const cp = (await createCheckpoint(token, appId, `${FLO_PREFIX} publish: fixes #${ids.join(", #")}`)).checkpoint_id;
    await deploy(token, appId, cp);
    for (const id of ids) await record({ p_edit: id, p_ok: true, p_user: userId, p_checkpoint: cp });
  } catch (e) {
    for (const id of ids) await record({ p_edit: id, p_ok: false, p_error: msg(e) }).catch(() => undefined);
  }
}

/** Undo: put the old text back exactly; if the fix was live, publish the site again. */
export async function undoEdit(row: SiteEditRow, userId: string) {
  try {
    const { appId, token } = await base44Token(row.connection_id);
    const reverse = [...row.edits].reverse().map((e) => ({ old_text: e.new_text, new_text: e.old_text }));
    try {
      await editFile(token, appId, row.file_path, reverse);
    } catch (e) {
      if (e instanceof Base44Error && e.status === 400) {
        throw new Error(`The text was changed again after this fix, so FLO.OS can't undo it safely. In Base44's version history, restore "${FLO_PREFIX}: before fix #${row.id}" if needed.`);
      }
      throw e;
    }
    const cp = (await createCheckpoint(token, appId, `${FLO_PREFIX} undo fix #${row.id}`)).checkpoint_id;
    if (row.was_published) await deploy(token, appId, cp);
    await record({ p_edit: row.id, p_ok: true, p_user: userId, p_checkpoint: cp, p_deployed: row.was_published });
  } catch (e) {
    await record({ p_edit: row.id, p_ok: false, p_error: msg(e) });
  }
}
