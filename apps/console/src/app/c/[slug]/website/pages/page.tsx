import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/AutoRefresh";
import { SubmitButton } from "@/components/SubmitButton";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { aiReady } from "@/lib/openrouter";
import { running } from "@/lib/page-engine";
import { PAGE_MSG } from "@/lib/page-messages";
import { cachedSiteInfo, DRAFT_COLS, DRAFT_LABEL, DRAFT_PILL, type DraftRow } from "@/lib/page-store";
import { dayIn, FLO_TZ, noonIn, whenIn } from "@/lib/time";
import { generatePage, savePageSettings } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function GenerateForm({ slug, connection, blocked }: { slug: string; connection: string; blocked: boolean }) {
  const site = await cachedSiteInfo(connection).catch((e: Error) => e.message);
  if (typeof site === "string") return <p className="empty">{site}</p>;
  return (
    <form action={generatePage} className="grid-form">
      <input type="hidden" name="slug" value={slug} />
      <label>Service
        <select name="service" required defaultValue="">
          <option value="" disabled>Pick a service</option>
          {site.services.map((s) => <option key={s.slug} value={s.slug}>{s.name}</option>)}
        </select>
      </label>
      <label>City
        <select name="city" required defaultValue="">
          <option value="" disabled>Pick a city</option>
          {site.regions.map((r) => (
            <optgroup key={r.slug} label={r.name}>
              {site.cities.filter((c) => c.region === r.slug).map((c) => <option key={c.slug} value={`${r.slug}/${c.slug}`}>{c.name}</option>)}
            </optgroup>
          ))}
        </select>
      </label>
      <label>Anything to include? <small>Optional: an angle, a neighborhood, something customers ask.</small>
        <textarea name="note" rows={2} maxLength={2000} />
      </label>
      <div><SubmitButton busy="Starting…" disabled={blocked}>Generate page</SubmitButton></div>
      {site.templates.length > 0 && (
        <p className="fine">Every city already has a standard page for {site.templates.join(", ")}. A page made here takes its place at the same address.</p>
      )}
    </form>
  );
}

export default async function PageBuilder({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ msg?: string }>;
}) {
  const [{ slug }, { msg }] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  if (!canOperate(role)) notFound();   // website work is staff work
  const { supabase } = await requireUser();
  const tz = client.business_timezone;
  const monthStart = noonIn(`${dayIn(new Date(), FLO_TZ).slice(0, 7)}-01`, FLO_TZ).getTime() - 12 * 3600_000;

  const [{ data: conn }, { data: settings }, { data: rows, error }, { data: usage }] = await Promise.all([
    supabase.from("connections").select("id").eq("client_id", client.id).eq("provider", "base44").eq("status", "active")
      .order("created_at").limit(1).maybeSingle(),
    supabase.from("page_settings").select("facts, monthly_cap, writer_model, research_model").eq("client_id", client.id).maybeSingle(),
    supabase.from("page_drafts").select(DRAFT_COLS).eq("client_id", client.id).neq("status", "discarded").order("id", { ascending: false }).limit(100),
    supabase.from("ai_usage").select("cost_usd").eq("client_id", client.id).gte("created_at", new Date(monthStart).toISOString()).limit(1000),
  ]);
  if (error) throw new Error(error.message);
  const drafts = (rows ?? []) as DraftRow[];
  const spent = (usage ?? []).reduce((s, u) => s + Number(u.cost_usd), 0);
  const facts = (settings?.facts ?? []) as string[];
  const ready = aiReady() && facts.length >= 3;

  return (
    <>
      <h1>Page builder</h1>
      <p className="sub">{client.name} · <Link href={`/c/${slug}/website`}>Website</Link> · <Link href={`/c/${slug}/website/fixes`}>Website fixes</Link></p>
      {msg && PAGE_MSG[msg] && <p className="banner">{PAGE_MSG[msg]}</p>}
      {drafts.some((d) => running(d.status)) && <AutoRefresh seconds={8} />}

      <section className="card">
        <h3>Generate a page</h3>
        {!conn ? (
          <p className="empty">The website isn&apos;t connected for editing. <Link href={`/c/${slug}/integrations#base44`}>Connect it on Integrations</Link>.</p>
        ) : (
          <>
            {!aiReady() && <p className="banner">Not set up yet: the AI key is missing. Add OPENROUTER_API_KEY in Vercel, then redeploy.</p>}
            {aiReady() && facts.length < 3 && <p className="banner">First add at least 3 facts about the company in Settings below. The writer may only say what&apos;s on that list.</p>}
            <Suspense fallback={<p className="empty">Asking the website for its cities and services…</p>}>
              <GenerateForm slug={slug} connection={conn.id} blocked={!ready} />
            </Suspense>
            <p className="fine">FLO.OS researches the city, writes the page, checks every claim, and shows it to you here. Nothing reaches the website until you approve it.</p>
          </>
        )}
      </section>

      <section className="card">
        <h3>Pages</h3>
        {drafts.length === 0 ? <p className="empty">No pages made yet.</p> : (
          <table><tbody>{drafts.map((d) => (
            <tr key={d.id}>
              <td><Link href={`/c/${slug}/website/pages/${d.id}`}>{d.service_name} in {d.city_name}</Link></td>
              <td><span className={`pill ${DRAFT_PILL[d.status] ?? ""}`}>{DRAFT_LABEL[d.status] ?? d.status}</span></td>
              <td className="fine" style={{ textAlign: "right" }}>{whenIn(d.created_at, tz)}</td>
            </tr>
          ))}</tbody></table>
        )}
      </section>

      <section className="card" id="settings">
        <h3>Settings</h3>
        <form action={savePageSettings} className="grid-form" style={{ maxWidth: 760 }}>
          <input type="hidden" name="slug" value={slug} />
          <label>Approved facts about {client.name} <small>One per line. Pages can only claim what is on this list or in a published project.</small>
            <textarea name="facts" rows={10} defaultValue={facts.join("\n")} placeholder={"Licensed general contractor since 2001\nFree written estimates"} />
          </label>
          <label>Monthly AI spending cap, in dollars <small>${spent.toFixed(2)} used this month. New work stops at the cap.</small>
            <input name="cap" type="number" min={0} max={500} step="1" required defaultValue={Number(settings?.monthly_cap ?? 20)} style={{ maxWidth: 140 }} />
          </label>
          <details>
            <summary className="fine">AI models (OpenRouter names)</summary>
            <label style={{ marginTop: 8 }}>Writer<input name="writer" required defaultValue={settings?.writer_model ?? "moonshotai/kimi-k3.1-pro"} /></label>
            <label style={{ marginTop: 8 }}>Research and fact check<input name="research" required defaultValue={settings?.research_model ?? "google/gemini-4-hydrogen"} /></label>
          </details>
          <div><SubmitButton busy="Saving…">Save settings</SubmitButton></div>
        </form>
      </section>
    </>
  );
}
