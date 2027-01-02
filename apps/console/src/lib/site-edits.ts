import "server-only";
import { unseal } from "./crypto";
import { schedulerDb, schedulerSecret } from "./collector";
import {
  Base44Error, buildCheck, createCheckpoint, createFile, deploy, editFile, getApp, getSeoValue, FLO_PREFIX, removeFile, setSeoValue,
  type Edit,
} from "./base44";

// Carries out a step a person started in the console (ADR 0008). The database has already moved
// the fix into its transient state (applying / publishing / undoing) under the user's own
// permission; this talks to Base44 and records the outcome with the scheduler secret.

export type SiteEditRow = {
  id: number; client_id: string; connection_id: string; status: string; file_path: string;
  edits: Edit[]; title: string; checkpoint_after: string | null; was_published: boolean; kind: "edit" | "create" | "seo";
};

const msg = (e: unknown) => (e instanceof Error ? e.message : "Base44 step failed");
// The full build also runs the site's own checks on generated pages and updates its page list.
const fullBuild = (path: string) => path.startsWith("scripts/") || path.startsWith("src/data/localPages/") || path === "package.json" || path === "vite.config.js";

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

const reversed = (edits: Edit[]) => [...edits].reverse().map((e) => ({ old_text: e.new_text, new_text: e.old_text }));

/** Puts a fix's change in place (or takes it back out). Returns the diff for an edit. */
async function change(token: string, appId: string, row: SiteEditRow, undo: boolean): Promise<string> {
  if (row.kind === "create") {
    if (undo) { await removeFile(token, appId, row.file_path); return ""; }
    await createFile(token, appId, row.file_path, row.edits[0].new_text);
    return `new file ${row.file_path}`;
  }
  return (await editFile(token, appId, row.file_path, undo ? reversed(row.edits) : row.edits)).diff;
}

/** An SEO setting: checks it still holds the value the fix expects, then saves the new one.
 * Base44 applies it to the live site straight away. */
async function changeSeo(token: string, appId: string, row: SiteEditRow, undo: boolean) {
  const { old_text, new_text } = row.edits[0];
  const [expect, next] = undo ? [new_text, old_text] : [old_text, new_text];
  const now = await getSeoValue(token, appId, row.file_path);
  if (now !== expect) {
    throw new Error(`This setting was changed in Base44 since the fix was written (it's now "${now || "not set"}"), so nothing was changed. Ask for a fresh draft.`);
  }
  await setSeoValue(token, appId, row.file_path, next);
  return `${row.file_path}: "${expect || "(not set)"}" → "${next || "(Base44 default)"}"`;
}

/** Approved: dry run, restore point, the change, a build check (the change is taken back out if
 * the site doesn't build), and a second restore point. Nothing is published. */
export async function applyEdit(row: SiteEditRow) {
  let before: string | null = null;
  try {
    const { appId, token } = await base44Token(row.connection_id);
    if (row.kind === "seo") {
      const diff = await changeSeo(token, appId, row, false);
      await record({ p_edit: row.id, p_ok: true, p_diff: diff });
      return;
    }
    if (row.kind === "edit") await editFile(token, appId, row.file_path, row.edits, true);   // text still there?
    before = (await createCheckpoint(token, appId, `${FLO_PREFIX}: before fix #${row.id}`)).checkpoint_id;
    const diff = await change(token, appId, row, false);
    const broken = await buildCheck(token, appId, fullBuild(row.file_path)).catch((e) => `build check failed to run: ${msg(e)}`);
    if (broken) {
      await change(token, appId, row, true);
      throw new Error(`The site didn't build with this fix, so it was taken back out. Nothing else changed.\n${broken}`);
    }
    const after = (await createCheckpoint(token, appId, `${FLO_PREFIX} fix #${row.id}: ${row.title}`)).checkpoint_id;
    await record({ p_edit: row.id, p_ok: true, p_checkpoint: after, p_checkpoint_before: before, p_diff: diff });
  } catch (e) {
    const text = e instanceof Base44Error && (e.status === 400 || e.status === 409)
      ? (row.kind === "create"
        ? "That file already exists, so nothing was created. Ask for a fresh draft."
        : "The page's current text doesn't match this fix any more (the site changed since it was written). Nothing was changed. Ask for a fresh draft.")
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

/** Undo: put the old text back exactly (or delete the created file); if the fix was live,
 * publish the site again. */
export async function undoEdit(row: SiteEditRow, userId: string) {
  try {
    const { appId, token } = await base44Token(row.connection_id);
    if (row.kind === "seo") {
      await changeSeo(token, appId, row, true);
      await record({ p_edit: row.id, p_ok: true, p_user: userId });
      return;
    }
    try {
      await change(token, appId, row, true);
    } catch (e) {
      if (e instanceof Base44Error && e.status === 400) {
        throw new Error(`The text was changed again after this fix, so FLO.OS can't undo it safely. In Base44's version history, restore "${FLO_PREFIX}: before fix #${row.id}" if needed.`);
      }
      throw e;
    }
    const broken = await buildCheck(token, appId, fullBuild(row.file_path)).catch((e) => `build check failed to run: ${msg(e)}`);
    if (broken) {
      await change(token, appId, row, false);
      throw new Error(`The site didn't build with this fix taken out (something else now depends on it), so it was left in.\n${broken}`);
    }
    const cp = (await createCheckpoint(token, appId, `${FLO_PREFIX} undo fix #${row.id}`)).checkpoint_id;
    if (row.was_published) await deploy(token, appId, cp);
    await record({ p_edit: row.id, p_ok: true, p_user: userId, p_checkpoint: cp, p_deployed: row.was_published });
  } catch (e) {
    await record({ p_edit: row.id, p_ok: false, p_error: msg(e) });
  }
}
