import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approvedText, buildPage, checkPrompt, looseNumbers, overlap, parseJson, quoteOnPage, readCheck, readResearch, siteContext,
  type SiteInfo, type Target,
} from "../src/lib/page-engine.ts";

// Made-up company, city and reviews.
const T: Target = { region: "north", city: "springfield", service: "roofing", city_name: "Springfield", county: "Example County", service_name: "Roofing", note: null };
const REVIEW = "They replaced our roof in three days. The crew was kind and cleaned up every night before leaving.";
const SITE: SiteInfo = {
  version: 1, origin: "https://example.com", dir: "src/data/localPages",
  regions: [{ slug: "north", name: "North" }],
  cities: [{ region: "north", slug: "springfield", name: "Springfield", county: "Example County", state: "CA" }, { region: "north", slug: "ogden", name: "Ogden", county: "Example County", state: "CA" }],
  services: [{ slug: "roofing", name: "Roofing" }], templates: ["roofing", "siding"],
  pages: [{ path: "/north/ogden/roofing", status: "published", title: "Roofing in Ogden", text: ["Ogden roofs take a beating from hail every single spring and most need a close look."] }],
  projects: [
    { slug: "smith-roof", title: "New roof in Springfield", location: "Springfield, CA", services: ["roofing"], customer: "Pat S.", review: REVIEW, description: "A new roof.", scope: "Tear-off", photos: ["https://media.base44.com/a.jpg", "https://media.base44.com/b.jpg"] },
    { slug: "mall", title: "Mall", location: "Springfield, CA", services: ["commercial"], customer: "GC", review: ".", description: "", scope: "", photos: ["https://media.base44.com/c.jpg"] },
    { slug: "far", title: "Far away", location: "Elsewhere, CA", services: ["decking"], customer: "Al", review: ".", description: "", scope: "", photos: [] },
  ],
};
const site = siteContext(SITE, T);
const research = readResearch({ facts: [
  { fact: "Springfield averages 42 inches of rain a year.", url: "https://weather.example.gov/x", source: "Weather office", quote: "Springfield averages 42 inches of rain each year" },
  { fact: "No quote", url: "https://x.example" }, { fact: "Not https", url: "http://x.example", quote: "one two three four five" },
], questions: ["How long does it take?"], rivals: [{ url: "javascript:alert(1)" }] });
research.facts[0].confirmed = true;

const long = (n: number) => Array.from({ length: 28 }, (_, i) => `${["Shingles", "Flashing", "Gutters", "Vents"][i % 4]} on wall ${"abcdefghijklmnopqrstuvwxyz"[(i + n) % 26]} need care`).join(", ") + ".";
const raw = () => ({
  metaTitle: "Roofing in Springfield | Example Co", metaDescription: "Roof repair and replacement in Springfield, built for a wet city. Get a free written estimate from a local crew today.",
  h1: "Roofing in Springfield", lead: "Springfield gets 42 inches of rain a year, so small roof leaks turn into big ones quickly here.", heroPhoto: "P1",
  facts: [{ value: "42 in.", label: "of rain a year" }, { value: "Free", label: "estimates" }, { value: "Local", label: "crew" }],
  sections: [
    { type: "text", h2: "One", body: [long(1)], source: "F1" },
    { type: "cards", h2: "Two", items: [{ title: "A", text: long(2) }, { title: "B", text: long(3) }] },
    { type: "steps", h2: "Three", steps: [{ title: "Look", text: "We look." }, { title: "Fix", text: "We fix." }, { title: "Clean", text: "We clean." }] },
    { type: "project", h2: "Four", body: [long(4)], photos: ["P1", "P2"], link: { to: "/projects/smith-roof", label: "See it" } },
    { type: "callout", h2: "Five", body: [long(5)] },
  ],
  quote: { project: "smith-roof", text: "The crew was kind and cleaned up every night before leaving." },
  faqs: [1, 2, 3, 4].map((n) => ({ q: `Question ${n}?`, a: "Yes." })),
  related: [{ to: "/projects", label: "Projects" }, { to: "/north", label: "North" }], cta: { title: "Leak?", subtitle: "Call us." },
});

test("only relevant home projects and photos are offered, and never a link to the page itself", () => {
  assert.deepEqual(site.projects.map((p) => p.slug), ["smith-roof"]);
  assert.equal(site.photos.length, 2);
  assert.ok(!site.links.some((l) => l.to === "/north/springfield/roofing"));
  assert.ok(site.links.some((l) => l.to === "/north/ogden/roofing"));
});

test("research keeps only facts with an https source and a quote", () => {
  assert.equal(research.facts.length, 1);
  assert.equal(research.rivals.length, 0);
});

test("a quote must really be on the source page, numbers included", () => {
  const f = research.facts[0];
  assert.ok(quoteOnPage(f, "Climate. Springfield averages 42 inches of rain each year, mostly in winter."));
  assert.ok(!quoteOnPage(f, "Springfield averages 24 inches of rain each year, mostly in winter."));
  assert.ok(!quoteOnPage(f, "Page not found"));
  assert.ok(!quoteOnPage({ text: "It rains 60 days a year", quote: f.quote }, "Springfield averages 42 inches of rain each year"));
  assert.ok(!quoteOnPage({ text: "x", quote: "rain each year" }, "rain each year"));
});

test("a good answer becomes a page with real photos, sources and review details filled in", () => {
  const { page, problems } = buildPage(raw(), T, site, research);
  assert.deepEqual(problems, []);
  assert.deepEqual(page.heroPhoto, { src: "https://media.base44.com/a.jpg", alt: "Finished project: New roof in Springfield" });
  const s = page.sections as { source?: unknown }[];
  assert.deepEqual(s[0].source, { label: "Weather office", url: "https://weather.example.gov/x" });
  assert.equal((page.quote as { author: string }).author, "Pat S., Springfield, CA");
});

test("made-up photos, links, sources and reviews are refused", () => {
  const bad = raw() as Record<string, unknown> & ReturnType<typeof raw>;
  bad.heroPhoto = "https://evil.example/x.jpg";
  bad.related = [{ to: "https://evil.example", label: "Hi" }, { to: "/north", label: "North" }];
  bad.sections[0].source = "F9";
  bad.quote = { project: "smith-roof", text: "The best roofers in the whole state, hands down, ever." };
  const { page, problems } = buildPage(bad, T, site, research);
  assert.equal(page.heroPhoto, undefined);
  assert.equal(page.quote, undefined);
  for (const w of ["photo", "link", "source", "word for word"]) assert.ok(problems.some((p) => p.includes(w)), w);
});

test("figures that aren't in the approved material are flagged", () => {
  const r = raw();
  r.faqs[0].a = "Most roofs last 25 years. We finish in 3 days.";
  const { page } = buildPage(r, T, site, research);
  const flags = looseNumbers(page, approvedText(T, site, research, ["Free estimates"]));
  assert.deepEqual(flags.map((f) => f.text), ["Most roofs last 25 years."]);
});

test("copied wording from another page is caught; fresh wording isn't", () => {
  const { page } = buildPage(raw(), T, site, research);
  assert.equal(overlap(page, site.others).worst.pct, 0);
  const same = overlap(page, [{ path: "/copy", text: [long(1), long(2), long(3), long(4), long(5)] }]);
  assert.ok(same.worst.pct > 15);
  assert.ok(same.flags.length > 0);
});

test("the checker's answer is matched back to sentences and must have the right shape", () => {
  const { page } = buildPage(raw(), T, site, research);
  const { lines } = checkPrompt(page, site, research, []);
  assert.equal(readCheck({ unsupported: [{ n: 0, why: "no" }, { n: 9999 }] }, lines).length, 1);
  assert.throws(() => readCheck({}, lines));
});

test("JSON is read with or without a code fence; a cut-off answer is an error", () => {
  assert.deepEqual(parseJson('Here:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(() => parseJson('{"a": [1, 2'));
});
