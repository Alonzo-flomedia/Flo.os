import "server-only";
import type { SiteInfo } from "./page-engine";

// Base44 platform API (ADR 0008). A FLO.OS client is connected to one Base44 app with a personal
// access token limited to that app. FLO.OS only calls this after a person approved the step.

const API = "https://app.base44.com/api";

export class Base44Error extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

async function b44<T>(token: string, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`, accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    // Only rate limits are retried: a POST that reached Base44 must not run twice.
    if (res.status === 429 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
      continue;
    }
    if (!res.ok) {
      let code: string | undefined, detail = "";
      try {
        const j = (await res.json()) as { message?: string; detail?: unknown; extra_data?: { code?: string } };
        code = j.extra_data?.code;
        detail = typeof j.message === "string" ? j.message : typeof j.detail === "string" ? j.detail : "";
      } catch { /* not JSON */ }
      // Never echo the request: it carries the token.
      const hint = res.status === 401 || res.status === 403 ? " (check the access token and its permission)"
        : code === "CREDITS_EXHAUSTED" ? " (the Base44 workspace is out of integration credits)" : "";
      throw new Base44Error(`Base44 returned ${res.status}${code ? ` ${code}` : ""}${hint}${detail ? `: ${detail.slice(0, 300)}` : ""}`, res.status, code);
    }
    return (await res.json()) as T;
  }
}

/** Accepts a bare app id or any Base44 link that contains one. */
export function parseAppId(input: string): string | null {
  const m = input.trim().match(/(?:^|[^0-9a-f])([0-9a-f]{24})(?:[^0-9a-f]|$)/i);
  return m ? m[1].toLowerCase() : null;
}

export type B44App = {
  id: string; name: string; status?: { state?: string; details?: string | null };
  last_deployed_at?: string | null; is_unpublished?: boolean; main_branch_protected?: boolean;
};
export const getApp = (token: string, appId: string) => b44<B44App>(token, "GET", `/apps/${appId}`);

export type B44Checkpoint = {
  id: string | null; name: string | null; created_by: string | null; created_date: string | null;
  last_deployed_at: string | null; preview_status?: string | null;
};
export const listCheckpoints = (token: string, appId: string, limit = 50) =>
  b44<B44Checkpoint[]>(token, "GET", `/apps/${appId}/app-checkpoints?limit=${limit}`);

export const createCheckpoint = (token: string, appId: string, name: string) =>
  b44<{ checkpoint_id: string; name: string }>(token, "POST", `/apps/${appId}/sandbox-bridge/create_checkpoint`, { name: name.slice(0, 200) });

export type Edit = { old_text: string; new_text: string };
export const editFile = (token: string, appId: string, path: string, edits: Edit[], dryRun = false) =>
  b44<{ path: string; diff: string; applied: boolean; warnings?: string[] | null }>(
    token, "POST", `/apps/${appId}/sandbox-bridge/edit_file`,
    { path, edits: edits.map((e) => ({ old_text: e.old_text, new_text: e.new_text })), dry_run: dryRun });

// ---- SEO settings (titles and descriptions Base44 puts in the page before any JavaScript runs).
type SeoSettings = { home_title?: string | null; home_description?: string | null;
  pages?: Record<string, { title?: string | null; description?: string | null }> };
const SEO_KEY = /^seo:(home_title|home_description|pages\.([A-Za-z][A-Za-z0-9_]{0,59})\.(title|description))$/;

function seoKey(key: string) {
  const m = SEO_KEY.exec(key);
  if (!m) throw new Error(`unknown SEO setting ${key}`);
  return m[2] ? { page: m[2], field: m[3] as "title" | "description" } : { home: m[1] as "home_title" | "home_description" };
}

/** The setting's current value, "" when it isn't set. */
export async function getSeoValue(token: string, appId: string, key: string) {
  const s = (await b44<{ result: SeoSettings }>(token, "GET", `/apps/${appId}/seo/settings`)).result ?? {};
  const k = seoKey(key);
  return ("home" in k ? s[k.home!] : s.pages?.[k.page!]?.[k.field!]) ?? "";
}

/** Saves one setting (a partial update; "" goes back to Base44's default). */
export async function setSeoValue(token: string, appId: string, key: string, value: string) {
  const k = seoKey(key);
  const settings = "home" in k ? { [k.home!]: value } : { pages: { [k.page!]: { [k.field!]: value } } };
  await b44(token, "PUT", `/apps/${appId}/seo/settings`, { settings });
}

/** Creates a new file; refuses if it already exists. */
export const createFile = (token: string, appId: string, path: string, content: string) =>
  b44<{ path: string; created: boolean }>(token, "POST", `/apps/${appId}/sandbox-bridge/write_file`,
    { path, content, overwrite: false });

export type RunResult = { stdout: string; stderr: string; exit_code: number; truncated: boolean };
const runCommand = (token: string, appId: string, command: string, timeoutMs = 300_000) =>
  b44<RunResult>(token, "POST", `/apps/${appId}/sandbox-bridge/run_command`, { command, timeout_ms: timeoutMs });

// Paths reach the shell only after both the database check and this one: plain characters only.
const SAFE_PATH = /^[A-Za-z0-9_./-]+$/;
const shellPath = (p: string) => {
  if (!SAFE_PATH.test(p) || p.includes("..") || p.startsWith("/")) throw new Error(`unsafe path ${p}`);
  return `'${p}'`;
};

/** Deletes a file FLO.OS created (undoing a "create" fix). */
export async function removeFile(token: string, appId: string, path: string) {
  const r = await runCommand(token, appId, `rm -- ${shellPath(path)}`, 60_000);
  if (r.exit_code !== 0) throw new Error(`Couldn't delete ${path}: ${(r.stderr || r.stdout).slice(-300)}`);
}

/** Builds the site in Base44's workspace into a throwaway folder. Changes to build scripts or
 * package.json run the full build (with its generators); anything else runs the bundler only.
 * Returns null when it builds, or the end of the build's output when it doesn't. */
export async function buildCheck(token: string, appId: string, fullBuild: boolean): Promise<string | null> {
  const out = "--outDir /tmp/flo-os-build-check --emptyOutDir --logLevel error";
  const cmd = fullBuild ? `npm run build -- ${out} 2>&1 | tail -n 40; exit \${PIPESTATUS[0]}`
    : `npx vite build ${out} 2>&1 | tail -n 40; exit \${PIPESTATUS[0]}`;
  const r = await runCommand(token, appId, cmd);
  return r.exit_code === 0 ? null : (r.stdout + r.stderr).slice(-1500) || `build exited with ${r.exit_code}`;
}

/** What the site already has (cities, services, written pages, projects), from its own script. */
export async function siteInfo(token: string, appId: string): Promise<SiteInfo> {
  const r = await runCommand(token, appId, "test -f scripts/page-engine-info.mjs || exit 44; node scripts/page-engine-info.mjs", 60_000);
  if (r.exit_code === 44) throw new Error("This website doesn't have the page design set yet.");
  if (r.exit_code !== 0 || r.truncated) throw new Error("The website couldn't list its cities and pages. Try again.");
  const s = JSON.parse(r.stdout) as SiteInfo;
  if (s.version !== 1 || !/^https:\/\/[a-z0-9.-]+$/.test(s.origin) || !/^src\/data\/[A-Za-z0-9_-]+$/.test(s.dir)) {
    throw new Error("The website's page design set is a version FLO.OS doesn't know.");
  }
  return s;
}

export const deploy =(token: string, appId: string, checkpointId: string) =>
  b44<{ checkpoint_id: string | null; deployed_at: string; share_url?: string | null; app_url: string | null }>(
    token, "POST", `/apps/${appId}/deploy`, { checkpoint_id: checkpointId });

/** A single-use link that opens the editor's current version (unpublished changes included). */
export async function previewLink(token: string, appId: string, path = "/"): Promise<string> {
  const r = await b44<{ preview_url: string; preview_token?: string | null }>(token, "GET", `/apps/${appId}/sandbox/preview-url`);
  const url = new URL(/^https?:\/\//.test(r.preview_url) ? r.preview_url : `https://${r.preview_url}`);
  url.pathname = path;
  if (r.preview_token) url.searchParams.set("_preview_token", r.preview_token);
  return url.toString();
}

export const FLO_PREFIX = "FLO.OS";

/** Saved versions made in Base44 (by people or its AI) after the live one: work that publishing
 * a FLO.OS fix would not include, or that is waiting to be published by someone. */
export function unpublishedOthers(checkpoints: B44Checkpoint[]) {
  const liveAt = checkpoints.reduce((m, c) => (c.last_deployed_at && c.last_deployed_at > m ? c.last_deployed_at : m), "");
  const live = checkpoints.find((c) => c.last_deployed_at === liveAt) ?? null;
  const after = checkpoints.filter((c) =>
    (!live?.created_date || (c.created_date ?? "") > live.created_date) && !(c.name ?? "").startsWith(FLO_PREFIX));
  return { live, after };
}
