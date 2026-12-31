// Decision cards (ADR 0011): which list a card belongs in, and the wording around it. Pure functions.
export type Call = "act" | "watch" | "ignore";
export type Verdict = "pending" | "worked" | "did_not_work" | "mixed" | "unclear";
export type Stage = "decide" | "check" | "doing" | "done" | "log";
export type CardState = { needs_call: boolean; call: Call | null; verdict: Verdict; review_on: string | null };
export type Reading = { last7: number; base: number; change_pct: number; from_day: string; to_day: string };

export const CALL_LABEL: Record<Call, string> = { act: "Act", watch: "Watch", ignore: "Ignore" };
export const isCall = (v: unknown): v is Call => v === "act" || v === "watch" || v === "ignore";
/** Days until we look at the result. The person can change it. */
export const CHECK_DAYS = { act: 28, watch: 7 } as const;

export function stageOf(c: CardState, today: string): Stage {
  if (c.verdict !== "pending" || c.call === "ignore") return "done";
  if (c.needs_call && !c.call) return "decide";
  if (c.review_on && c.review_on <= today) return "check";
  if (c.call || c.review_on) return "doing";
  return "log";   // observations, lessons and automatic notes: nothing to do
}

export const dayText = (d: string) =>
  new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

export function readingText(r: Reading): string {
  const n = (v: number) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 1 });
  return `${n(r.last7)} from ${dayText(r.from_day)} to ${dayText(r.to_day)}, against about ${n(r.base)} a week before (${r.change_pct > 0 ? "up" : "down"} ${Math.abs(r.change_pct)}%).`;
}

/** What was decided about an alert that is still showing. */
export function callText(c: { call: Call; review_on: string | null }): string {
  const check = c.review_on ? ` Check on ${dayText(c.review_on)}.` : "";
  return c.call === "act" ? `You're acting on this.${check}`
    : c.call === "watch" ? `You're watching this.${check}`
    : "You ignored this. It stays quiet until next week.";
}

export type SeoWork = { last: string | null; days: number | null; idle: boolean };
export const seoWorkText = (w: SeoWork) => w.last === null
  ? "No SEO or website work has been recorded yet."
  : `No SEO or website work recorded in ${w.days} days. Last: ${dayText(w.last)}.`;
