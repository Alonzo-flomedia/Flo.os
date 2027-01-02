import "server-only";
import { unstable_cache } from "next/cache";
import { siteInfo } from "./base44";
import type { Flag, Research } from "./page-engine";
import { base44Token } from "./site-edits";

export type DraftRow = {
  id: number; region: string; city: string; service: string; city_name: string; service_name: string; note: string | null;
  status: string; failed_step: string | null; round: number; lease_until: string | null; error: string | null;
  site_edit_id: number | null; created_at: string; updated_at: string;
};
export const DRAFT_COLS = "id, region, city, service, city_name, service_name, note, status, failed_step, round, lease_until, error, site_edit_id, created_at, updated_at";
export type DraftFull = DraftRow & {
  page: Record<string, unknown> | null; research: Research | null; origin: string | null;
  flags: Flag[] | null; clean: boolean | null; overlap: { path: string; pct: number } | null; words: number | null;
};

export const DRAFT_LABEL: Record<string, string> = {
  researching: "Researching…", writing: "Writing…", checking: "Checking facts…", fixing: "Correcting…",
  ready: "Ready for you", sent: "Sent to the website", failed: "Stopped", discarded: "Discarded",
};
export const DRAFT_PILL: Record<string, string> = {
  researching: "running", writing: "running", checking: "running", fixing: "running", ready: "pending", sent: "active", failed: "failed",
};

/** Cities, services and pages the website has, kept for an hour (asking Base44 takes seconds). */
export const cachedSiteInfo = (connectionId: string) =>
  unstable_cache(async () => {
    const { appId, token } = await base44Token(connectionId);
    const { regions, cities, services, templates, pages } = await siteInfo(token, appId);
    return { regions, cities, services, templates, pages: pages.map((p) => ({ path: p.path, title: p.title })) };
  }, ["site-info", connectionId], { revalidate: 3600, tags: [`site-info:${connectionId}`] })();
