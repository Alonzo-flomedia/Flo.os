import "server-only";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { parse, type HTMLElement } from "node-html-parser";

/**
 * Platform-agnostic website crawler: works from the URL alone (WordPress, Base44, Wix,
 * hand-built...). Reads robots.txt and sitemaps, follows internal links, and records SEO
 * facts and issues per page. Fetches only public addresses (SSRF guard on every hop).
 */

const UA = "FLO.OS-SiteAudit/1.0 (+https://app.flomediamarketing.com)";
const SKIP_EXT = /\.(pdf|jpe?g|png|gif|webp|svg|ico|zip|mp4|mov|mp3|css|js|xml|json|txt|docx?|xlsx?)$/i;
const MAX_BYTES = 2_000_000;

export type PageResult = {
  url: string; status_code: number | null; final_url: string | null; title: string | null;
  meta_description: string | null; h1: string | null; h1_count: number; canonical: string | null;
  noindex: boolean; word_count: number; images_missing_alt: number; internal_links: number;
  response_ms: number | null; content_hash: string | null; issues: string[];
};
export type CrawlResult = {
  root_url: string; status: "succeeded" | "partial" | "failed"; pages_found: number;
  started_at: string; error: string | null; pages: PageResult[];
};

// ---- SSRF guard ------------------------------------------------------------
function privateIp(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") ||
        v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb")) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? privateIp(mapped[1]) : false;
  }
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}

async function assertPublic(u: URL) {
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http(s) websites can be crawled");
  if (u.port && u.port !== "80" && u.port !== "443") throw new Error("Non-standard ports are not crawled");
  if (u.username || u.password) throw new Error("URLs with credentials are not crawled");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    throw new Error("Private addresses are not crawled");
  }
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addrs.length === 0 || addrs.some((a) => privateIp(a.address))) throw new Error("Private addresses are not crawled");
}

/** fetch with manual redirects (each hop re-checked), timeout and size cap. */
async function safeFetch(start: string, timeoutMs = 10_000) {
  let url = new URL(start);
  const t0 = Date.now();
  for (let hop = 0; hop < 6; hop++) {
    await assertPublic(url);
    const res = await fetch(url, {
      redirect: "manual", signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5" },
    });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.body?.cancel();
      url = new URL(loc, url);
      continue;
    }
    const type = res.headers.get("content-type") ?? "";
    let body = "";
    if (res.body && /html|xml|text/.test(type)) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) { await reader.cancel(); break; }
        chunks.push(value);
      }
      body = Buffer.concat(chunks).toString("utf8");
    } else {
      await res.body?.cancel();
    }
    return { status: res.status, finalUrl: url.toString(), type, body, ms: Date.now() - t0 };
  }
  throw new Error("Too many redirects");
}

/** The words on one public page, for checking that a quote is really there. */
export async function pageText(url: string): Promise<string> {
  const r = await safeFetch(url, 15_000);
  if (r.status !== 200 || !r.body) return "";
  const doc = parse(r.body);
  doc.querySelectorAll("script, style, noscript, svg").forEach((n) => n.remove());
  return doc.structuredText.replace(/\s+/g, " ");
}

// ---- helpers ---------------------------------------------------------------
const sameSite = (a: string, b: string) => a.replace(/^www\./, "") === b.replace(/^www\./, "");

function normalize(href: string, base: URL, rootHost: string): string | null {
  try {
    const u = new URL(href, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!sameSite(u.hostname.toLowerCase(), rootHost)) return null;
    if (SKIP_EXT.test(u.pathname)) return null;
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|gclid|fbclid|msclkid)/i.test(k)) u.searchParams.delete(k);
    u.hostname = u.hostname.toLowerCase();
    return u.toString();
  } catch {
    return null;
  }
}

/** robots.txt: rules for "*" (consecutive User-agent lines share one group). */
function robotsRules(txt: string) {
  const disallow: string[] = [];
  const allow: string[] = [];
  const sitemaps: string[] = [];
  let agents: string[] = [];
  let inRules = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const v = line.slice(i + 1).trim();
    if (key === "sitemap") { if (v) sitemaps.push(v); continue; }
    if (key === "user-agent") {
      if (inRules) { agents = []; inRules = false; }
      agents.push(v.toLowerCase());
      continue;
    }
    if (key === "disallow" || key === "allow") {
      inRules = true;
      if (agents.includes("*") && v) (key === "disallow" ? disallow : allow).push(v);
    }
  }
  return { disallow, allow, sitemaps };
}

/** Longest matching rule wins; Allow beats Disallow on a tie (Google's interpretation). */
const blocked = (url: string, rules: { disallow: string[]; allow: string[] }) => {
  const path = new URL(url).pathname;
  const best = (list: string[]) =>
    Math.max(-1, ...list.map((r) => r.replace(/\*.*$/, "")).filter((r) => path.startsWith(r)).map((r) => r.length));
  const d = best(rules.disallow), a = best(rules.allow);
  return d >= 0 && d > a;
};

const text = (el: HTMLElement | null | undefined) => el?.text.replace(/\s+/g, " ").trim() || null;

function analyze(url: string, html: string, rootHost: string) {
  const doc = parse(html, { blockTextElements: { script: false, style: false, noscript: false } });
  const title = text(doc.querySelector("title"));
  const meta = (name: string) =>
    doc.querySelector(`meta[name="${name}"]`)?.getAttribute("content")?.trim() ||
    doc.querySelector(`meta[name="${name.toUpperCase()}"]`)?.getAttribute("content")?.trim() || null;
  const description = meta("description");
  const robots = (meta("robots") ?? "").toLowerCase();
  const h1s = doc.querySelectorAll("h1");
  const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null;
  const bodyText = (doc.querySelector("body") ?? doc).text.replace(/\s+/g, " ").trim();
  const words = bodyText ? bodyText.split(" ").length : 0;
  const imgsNoAlt = doc.querySelectorAll("img").filter((i) => !(i.getAttribute("alt") ?? "").trim()).length;
  const base = new URL(url);
  const links = new Set<string>();
  for (const a of doc.querySelectorAll("a[href]")) {
    if ((a.getAttribute("rel") ?? "").includes("nofollow")) continue;
    const n = normalize(a.getAttribute("href")!, base, rootHost);
    if (n) links.add(n);
  }
  return {
    title, description, h1: text(h1s[0]), h1Count: h1s.length, canonical, words, imgsNoAlt,
    noindex: robots.includes("noindex"), links: [...links],
    hash: createHash("sha256").update(bodyText).digest("hex").slice(0, 32),
  };
}

// ---- crawl -----------------------------------------------------------------
export async function crawlSite(rootInput: string, opts: { maxPages?: number; budgetMs?: number } = {}): Promise<CrawlResult> {
  const maxPages = opts.maxPages ?? 150;
  const deadline = Date.now() + (opts.budgetMs ?? 120_000);
  const started_at = new Date().toISOString();
  const fail = (error: string): CrawlResult =>
    ({ root_url: rootInput, status: "failed", pages_found: 0, started_at, error, pages: [] });

  let root: URL;
  try {
    root = new URL(/^https?:\/\//i.test(rootInput) ? rootInput : `https://${rootInput}`);
    await assertPublic(root);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Invalid website address");
  }

  // Resolve the canonical home (http→https, www redirects) first.
  let home;
  try {
    home = await safeFetch(root.toString());
  } catch (e) {
    return fail(`Couldn't reach the website: ${e instanceof Error ? e.message : "unknown error"}`);
  }
  const homeUrl = new URL(home.finalUrl);
  const rootHost = homeUrl.hostname.toLowerCase();

  const empty = { disallow: [] as string[], allow: [] as string[], sitemaps: [] as string[] };
  const robots = await safeFetch(new URL("/robots.txt", homeUrl).toString())
    .then((r) => (r.status === 200 ? robotsRules(r.body) : empty)).catch(() => empty);
  const { sitemaps } = robots;
  if (blocked(homeUrl.toString(), robots)) {
    return fail("The site's robots.txt asks all crawlers to stay out, so nothing was crawled. " +
      "This is common on 'coming soon' or unpublished sites, and it also keeps Google out.");
  }

  // Seed from sitemaps (nested indexes up to 10 files).
  const seeds = new Set<string>();
  const sitemapQueue = sitemaps.length ? [...sitemaps] : [new URL("/sitemap.xml", homeUrl).toString()];
  for (let i = 0; i < sitemapQueue.length && i < 10 && Date.now() < deadline; i++) {
    try {
      const r = await safeFetch(sitemapQueue[i]);
      if (r.status !== 200) continue;
      const locs = [...r.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
      if (/<sitemapindex/i.test(r.body)) sitemapQueue.push(...locs);
      else for (const l of locs) { const n = normalize(l, homeUrl, rootHost); if (n) seeds.add(n); }
    } catch { /* sitemap optional */ }
  }

  const homeNorm = normalize(homeUrl.toString(), homeUrl, rootHost) ?? homeUrl.toString();
  const queue: string[] = [homeNorm, ...[...seeds].filter((s) => s !== homeNorm)];
  const seen = new Set(queue);
  const pages: PageResult[] = [];
  const linkMap = new Map<string, string[]>();
  let truncated = false;

  const visit = async (url: string) => {
    if (blocked(url, robots)) return;
    try {
      const r = url === homeNorm ? home : await safeFetch(url);
      const isHtml = /html/.test(r.type);
      const base: PageResult = {
        url, status_code: r.status, final_url: r.finalUrl !== url ? r.finalUrl : null, title: null,
        meta_description: null, h1: null, h1_count: 0, canonical: null, noindex: false, word_count: 0,
        images_missing_alt: 0, internal_links: 0, response_ms: r.ms, content_hash: null, issues: [],
      };
      if (r.status >= 400) base.issues.push("http_error");
      if (r.status === 200 && isHtml && r.body) {
        const a = analyze(r.finalUrl, r.body, rootHost);
        Object.assign(base, {
          title: a.title, meta_description: a.description, h1: a.h1, h1_count: a.h1Count, canonical: a.canonical,
          noindex: a.noindex, word_count: a.words, images_missing_alt: a.imgsNoAlt, internal_links: a.links.length,
          content_hash: a.hash,
        });
        const iss = base.issues;
        if (!a.title) iss.push("missing_title");
        else if (a.title.length > 60) iss.push("title_too_long");
        else if (a.title.length < 15) iss.push("title_too_short");
        if (!a.description) iss.push("missing_meta_description");
        else if (a.description.length > 160) iss.push("meta_description_too_long");
        if (a.h1Count === 0) iss.push("missing_h1");
        if (a.h1Count > 1) iss.push("multiple_h1");
        if (a.noindex) iss.push("noindex");
        if (a.words < 200) iss.push("thin_content");
        if (a.imgsNoAlt > 0) iss.push("images_missing_alt");
        if (r.ms > 3000) iss.push("slow_response");
        if (new URL(r.finalUrl).protocol !== "https:") iss.push("not_https");
        linkMap.set(url, a.links);
        for (const l of a.links) {
          if (!seen.has(l)) {
            if (seen.size >= maxPages * 3) { truncated = true; continue; }
            seen.add(l); queue.push(l);
          }
        }
      }
      if (r.status === 200 && !isHtml) return; // not a web page (PDF etc.)
      pages.push(base);
    } catch (e) {
      pages.push({
        url, status_code: null, final_url: null, title: null, meta_description: null, h1: null, h1_count: 0,
        canonical: null, noindex: false, word_count: 0, images_missing_alt: 0, internal_links: 0, response_ms: null,
        content_hash: null, issues: ["unreachable"],
      });
      void e;
    }
  };

  // Small worker pool: polite to the client's server, fast enough for ~150 pages.
  let next = 0;
  const worker = async () => {
    // `next` counts pages started, so the pool never exceeds maxPages.
    while (next < queue.length && next < maxPages && Date.now() < deadline) {
      await visit(queue[next++]);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (next < queue.length) truncated = true;

  // Site-wide checks.
  const byStatus = new Map(pages.map((p) => [p.url, p.status_code]));
  const dupes = (key: "title" | "meta_description", code: string) => {
    const groups = new Map<string, PageResult[]>();
    for (const p of pages) if (p[key] && p.status_code === 200 && !p.noindex) groups.set(p[key]!, [...(groups.get(p[key]!) ?? []), p]);
    for (const g of groups.values()) if (g.length > 1) for (const p of g) p.issues.push(code);
  };
  dupes("title", "duplicate_title");
  dupes("meta_description", "duplicate_meta_description");
  for (const p of pages) {
    const links = linkMap.get(p.url) ?? [];
    if (links.some((l) => (byStatus.get(l) ?? 0) >= 400)) p.issues.push("links_to_broken_page");
  }

  return {
    root_url: homeUrl.origin, status: truncated ? "partial" : "succeeded", pages_found: seen.size,
    started_at, error: truncated ? `Stopped at ${pages.length} pages (limit ${maxPages}).` : null, pages,
  };
}

export const ISSUE_INFO: Record<string, { label: string; severity: 1 | 2 | 3 }> = {
  http_error: { label: "Page returns an error (4xx/5xx)", severity: 3 },
  unreachable: { label: "Page couldn't be loaded", severity: 3 },
  links_to_broken_page: { label: "Links to a broken page", severity: 3 },
  noindex: { label: "Hidden from Google (noindex)", severity: 3 },
  missing_title: { label: "Missing page title", severity: 3 },
  missing_h1: { label: "Missing main heading (H1)", severity: 2 },
  missing_meta_description: { label: "Missing meta description", severity: 2 },
  duplicate_title: { label: "Same title as another page", severity: 2 },
  duplicate_meta_description: { label: "Same description as another page", severity: 1 },
  thin_content: { label: "Thin content (under 200 words)", severity: 2 },
  not_https: { label: "Not served over HTTPS", severity: 3 },
  slow_response: { label: "Slow response (over 3s)", severity: 2 },
  title_too_long: { label: "Title too long (over 60 characters)", severity: 1 },
  title_too_short: { label: "Title too short", severity: 1 },
  meta_description_too_long: { label: "Description too long (over 160 characters)", severity: 1 },
  multiple_h1: { label: "More than one H1", severity: 1 },
  images_missing_alt: { label: "Images missing alt text", severity: 1 },
};
