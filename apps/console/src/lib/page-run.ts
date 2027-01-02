import "server-only";
import { siteInfo } from "./base44";
import { schedulerDb, schedulerSecret } from "./collector";
import { pageText } from "./crawler";
import { AiError, ask, searchWeb, type Usage } from "./openrouter";
import {
  approvedText, buildPage, checkPrompt, fixPrompt, looseNumbers, overlap, parseJson, quoteOnPage, readCheck, readResearch,
  researchPrompt, running, sentences, siteContext, writePrompt, type Flag, type Research, type SiteContext, type Target,
} from "./page-engine";
import { base44Token } from "./site-edits";

// Runs one step of a page draft (ADR 0012), saves it, then starts the next in a fresh server run,
// because one run is limited to 300 seconds. Nothing here writes to the website.

const MIN_FACTS = 5;
const MAX_ROUNDS = 2;   // automatic corrections before a person looks

type Claimed = Target & {
  id: number; status: string; attempt: number; round: number; connection_id: string; client_name: string; facts: string[];
  writer_model: string; research_model: string; site: SiteContext | null; research: Research | null;
  checks: { raw?: Record<string, unknown>; todo?: Flag[]; asked?: string } | null;
};
type Result = { status: string; patch?: Record<string, unknown>; error?: string };

/** Asks this app to run the draft's current step in its own server run. */
export async function startStep(draft: number) {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const base = host ? `https://${host}` : `http://localhost:${process.env.PORT ?? 3000}`;
  const res = await fetch(`${base}/api/cron/page-step`, {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000),
    headers: { authorization: `Bearer ${schedulerSecret()}`, "content-type": "application/json" }, body: JSON.stringify({ draft }),
  });
  if (!res.ok) throw new Error(`page step returned ${res.status}`);
}

export async function runStep(draft: number) {
  const db = schedulerDb(), secret = schedulerSecret();
  const { data, error } = await db.rpc("claim_page_step", { p_secret: secret, p_draft: draft });
  if (error) throw new Error(error.message);
  if (!data) return;
  const d = data as Claimed;
  const used: Usage[] = [];
  let out: Result;
  try {
    out = await step(d, used);
  } catch (e) {
    if (e instanceof AiError && e.usage) used.push(e.usage);
    out = { status: "failed", error: e instanceof Error ? e.message : "This step failed." };
  }
  const { data: kept, error: e2 } = await db.rpc("record_page_step", {
    p_secret: secret, p_draft: draft, p_attempt: d.attempt, p_status: out.status, p_patch: out.patch ?? {}, p_error: out.error ?? null, p_usage: used,
  });
  if (e2) throw new Error(e2.message);
  if (kept && running(out.status)) await startStep(draft);
}

async function step(d: Claimed, used: Usage[]): Promise<Result> {
  const call = async (p: Promise<{ text: string; usage: Usage }>) => { const a = await p; used.push(a.usage); return parseJson(a.text); };

  if (d.status === "researching") {
    const { appId, token } = await base44Token(d.connection_id);
    const site = siteContext(await siteInfo(token, appId), d);
    const research = readResearch(await call(searchWeb(d.research_model, researchPrompt(d))));
    // Open every cited page ourselves and look for the quote. What isn't there isn't used.
    const urls = [...new Set(research.facts.map((f) => f.url))];
    const pages = new Map(await Promise.all(urls.map(async (u) => [u, await pageText(u).catch(() => "")] as const)));
    for (const f of research.facts) f.confirmed = quoteOnPage(f, pages.get(f.url) ?? "");
    const n = research.facts.filter((f) => f.confirmed).length;
    if (n < MIN_FACTS) {
      return { status: "failed", patch: { site, research }, error: `Only ${n} of ${research.facts.length} facts could be confirmed on the pages they came from, and a page needs ${MIN_FACTS}. Try again, or pick another city.` };
    }
    return { status: "writing", patch: { site, research } };
  }

  const site = d.site!, research = d.research!;
  if (d.status === "writing") {
    const p = writePrompt(d, d.client_name, site, research, d.facts);
    return { status: "checking", patch: { checks: { raw: await call(ask(d.writer_model, p.system, p.user)) }, round: 0 } };
  }
  const raw = d.checks?.raw ?? {};
  if (d.status === "fixing") {
    const p = fixPrompt(d, d.client_name, site, research, d.facts, raw, d.checks?.todo ?? [], d.checks?.asked ?? "");
    return { status: "checking", patch: { checks: { raw: await call(ask(d.writer_model, p.system, p.user)) } } };
  }

  const again = (todo: Flag[]): Result => ({ status: "fixing", patch: { checks: { raw, todo }, round: d.round + 1 } });
  const { page, problems } = buildPage(raw, d, site, research);
  if (problems.length) {
    if (d.round < MAX_ROUNDS) return again(problems.map((why) => ({ text: "(format)", why })));
    return { status: "failed", error: `The page still isn't right after ${MAX_ROUNDS} corrections: ${problems.slice(0, 4).join("; ")}. Try again.` };
  }
  const c = checkPrompt(page, site, research, d.facts);
  const claims = readCheck(await call(ask(d.research_model, c.system, c.user)), c.lines);
  const same = overlap(page, site.others);
  const figures = looseNumbers(page, approvedText(d, site, research, d.facts));
  const flags = [...claims, ...figures.filter((f) => !claims.some((x) => x.text === f.text)), ...same.flags];
  if (flags.length && d.round < MAX_ROUNDS) return again(flags);
  const words = sentences(page).join(" ").split(/\s+/).length;
  return { status: "ready", patch: { page, checks: { raw, flags, clean: flags.length === 0, overlap: same.worst, words } } };
}
