import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { SubmitButton } from "@/components/SubmitButton";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { pagePath, running } from "@/lib/page-engine";
import { PAGE_MSG } from "@/lib/page-messages";
import { DRAFT_COLS, DRAFT_LABEL, DRAFT_PILL, type DraftFull } from "@/lib/page-store";
import { decideDraft, previewDraft, sendDraft } from "../actions";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // approving waits for Base44 to build the site

const STEPS = [["researching", "Research the city"], ["writing", "Write the page"], ["checking", "Check every claim"]] as const;
const EDIT_LABEL: Record<string, string> = {
  proposed: "Waiting on Website fixes", applying: "Going into the website's editor…", applied: "In the website's editor. Not live yet.",
  publishing: "Publishing…", published: "Live", undoing: "Being taken out…", undone: "Taken out", rejected: "Rejected", failed: "Didn't go in",
};

type Item = { title: string; text?: string; points?: string[] };
type Section = {
  type: string; h2: string; body?: string[]; bullets?: string[]; items?: Item[]; steps?: Item[]; after?: string;
  photos?: { src: string; alt: string }[]; source?: { label: string; url: string }; link?: { label: string; to: string };
};
type PageJson = {
  metaTitle: string; metaDescription: string; h1: string; lead: string; heroPhoto?: { src: string; alt: string };
  facts: { value: string; label: string }[]; sections: Section[]; quote?: { text: string; author: string; context: string };
  faqs: { q: string; a: string }[]; related: { label: string; to: string }[]; cta: { title: string; subtitle: string };
};
const NAME: Record<string, string> = {
  text: "Text", callout: "Highlight box", cards: "Cards", steps: "Steps", compare: "Side by side", factors: "Price factors",
  project: "Real project", gallery: "Photos",
};

function PageText({ p }: { p: PageJson }) {
  return (
    <article className="page-text">
      <p className="fine">Google title: <b>{p.metaTitle}</b><br />Google description: {p.metaDescription}</p>
      <h2>{p.h1}</h2>
      <p>{p.lead}</p>
      <div className="stats">{p.facts.map((f) => <div key={f.label}><strong style={{ fontSize: 18 }}>{f.value}</strong><span>{f.label}</span></div>)}</div>
      {p.sections.map((s) => (
        <section key={s.h2}>
          <h3>{s.h2} <small className="fine">{NAME[s.type] ?? s.type}</small></h3>
          {s.body?.map((b, i) => <p key={i}>{b}</p>)}
          {s.bullets && <ul>{s.bullets.map((b) => <li key={b}>{b}</li>)}</ul>}
          {[...(s.items ?? []), ...(s.steps ?? [])].map((m) => (
            <div key={m.title}><b>{m.title}</b>{m.text && <p>{m.text}</p>}{m.points && <ul>{m.points.map((x) => <li key={x}>{x}</li>)}</ul>}</div>
          ))}
          {s.after && <p>{s.after}</p>}
          {s.photos && <p className="fine">Photos: {s.photos.map((x) => x.alt).join("; ")}</p>}
          {s.source && <p className="fine">Source shown on the page: <a href={s.source.url} target="_blank" rel="noreferrer">{s.source.label}</a></p>}
        </section>
      ))}
      {p.quote && <blockquote>“{p.quote.text}”<br /><span className="fine">{p.quote.author}. {p.quote.context}</span></blockquote>}
      <h3>Questions</h3>
      {p.faqs.map((f) => <div key={f.q}><b>{f.q}</b><p>{f.a}</p></div>)}
      <h3>{p.cta.title}</h3><p>{p.cta.subtitle}</p>
    </article>
  );
}

export default async function PageDraft({ params, searchParams }: {
  params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ msg?: string }>;
}) {
  const [{ slug, id }, { msg }] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  if (!canOperate(role) || !/^\d{1,15}$/.test(id)) notFound();
  const { supabase } = await requireUser();
  const [{ data }, { data: usage }] = await Promise.all([
    supabase.from("page_drafts")
      .select(`${DRAFT_COLS}, page, research, origin:site->>origin, flags:checks->flags, clean:checks->clean, overlap:checks->overlap, words:checks->words`)
      .eq("id", id).eq("client_id", client.id).maybeSingle(),
    supabase.from("ai_usage").select("cost_usd").eq("draft_id", id).eq("client_id", client.id).limit(200),
  ]);
  if (!data) notFound();
  const d = data as unknown as DraftFull;
  const { data: edit } = d.site_edit_id
    ? await supabase.from("site_edits").select("id, status, error").eq("id", d.site_edit_id).maybeSingle() : { data: null };
  const cost = (usage ?? []).reduce((s, u) => s + Number(u.cost_usd), 0);
  const busy = running(d.status);
  const stalled = busy && (d.lease_until ? Date.parse(d.lease_until) < Date.now() : Date.now() - Date.parse(d.updated_at) > 60_000);
  const at = d.status === "fixing" ? 1 : STEPS.findIndex(([k]) => k === d.status);
  const flags = d.flags ?? [];
  const again = edit && ["rejected", "failed", "undone"].includes(edit.status);
  const canSend = d.page && (d.status === "ready" || (d.status === "sent" && (again || !edit)));
  const facts = d.research?.facts ?? [];
  const hidden = <><input type="hidden" name="slug" value={slug} /><input type="hidden" name="id" value={d.id} /></>;

  return (
    <>
      <h1>{d.service_name} in {d.city_name}</h1>
      <p className="sub"><Link href={`/c/${slug}/website/pages`}>Page builder</Link> · {d.origin ?? ""}{pagePath(d)}</p>
      {msg && PAGE_MSG[msg] && <p className="banner">{PAGE_MSG[msg]}</p>}
      {(busy || edit?.status === "applying") && <AutoRefresh />}

      <section className="card">
        <h3><span className={`pill ${DRAFT_PILL[d.status] ?? ""}`}>{DRAFT_LABEL[d.status] ?? d.status}</span></h3>
        {busy && (
          <ol>{STEPS.map(([k, label], i) => (
            <li key={k} className={i > at ? "empty" : ""}>{label}{i < at ? " ✓" : i === at ? (d.round > 0 || d.status === "fixing" ? " (correcting what the check found)" : " …") : ""}</li>
          ))}</ol>
        )}
        {stalled && <form action={decideDraft} className="row">{hidden}<input type="hidden" name="action" value="retry" /><span>This step stopped partway.</span><SubmitButton busy="Starting…">Continue</SubmitButton></form>}
        {d.error && <p className="banner">{d.error}</p>}
        {d.status === "failed" && (
          <div className="row">
            <form action={decideDraft}>{hidden}<input type="hidden" name="action" value="retry" /><SubmitButton busy="Starting…">Try again</SubmitButton></form>
            <form action={decideDraft}>{hidden}<input type="hidden" name="action" value="discard" /><SubmitButton busy="Discarding…" className="link">Discard</SubmitButton></form>
          </div>
        )}
        {d.note && <p className="fine">You asked for: {d.note}</p>}
        <p className="fine">
          AI cost so far: ${cost.toFixed(2)}{d.words ? ` · ${d.words} words` : ""}
          {d.overlap ? ` · Closest existing page shares ${d.overlap.pct}% of its wording` : ""}
          {facts.length ? ` · ${facts.filter((f) => f.confirmed).length} of ${facts.length} facts confirmed at their source` : ""}
        </p>
        {edit && <p>Website: <b>{EDIT_LABEL[edit.status] ?? edit.status}</b> {edit.error && <span className="err">{edit.error}</span>}</p>}
        {edit && ["applied", "published"].includes(edit.status) && (
          <div className="row">
            <form action={previewDraft} target="_blank">{hidden}<SubmitButton busy="Opening…">See the page</SubmitButton></form>
            <Link href={`/c/${slug}/website/fixes#fix-${edit.id}`}>{edit.status === "applied" ? "Publish or undo on Website fixes" : "Undo on Website fixes"}</Link>
          </div>
        )}
      </section>

      {canSend && (
        <section className="card">
          <h3>Your call</h3>
          {flags.length > 0 ? (
            <>
              <p>The checker still has {flags.length} open {flags.length === 1 ? "question" : "questions"}:</p>
              <ul>{flags.map((f, i) => <li key={i}>“{f.text}” <span className="fine">{f.why}</span></li>)}</ul>
            </>
          ) : <p>Every claim matched the fact sheet, the approved facts or a published project.</p>}
          <form action={sendDraft}>
            {hidden}
            {flags.length > 0 && <label className="row" style={{ gap: 6, marginBottom: 8 }}><input type="checkbox" name="reviewed" value="yes" required /> I checked these and they&apos;re fine</label>}
            <SubmitButton busy="Building the site… up to a few minutes">Approve and preview</SubmitButton>
            <p className="fine">Puts the page in the website&apos;s editor so you can see it with its real design. It isn&apos;t live until you publish.</p>
          </form>
          {d.status === "ready" && (
            <>
              <form action={decideDraft} className="grid-form" style={{ marginTop: 12 }}>
                {hidden}<input type="hidden" name="action" value="change" />
                <label>Want something different?<textarea name="note" rows={2} required maxLength={2000} placeholder="Example: talk more about older homes, shorter intro" /></label>
                <div><SubmitButton busy="Starting…" className="secondary">Rewrite with this note</SubmitButton></div>
              </form>
              <form action={decideDraft} style={{ marginTop: 10 }}>{hidden}<input type="hidden" name="action" value="discard" /><SubmitButton busy="Discarding…" className="link">Discard this page</SubmitButton></form>
            </>
          )}
        </section>
      )}

      {d.page && !busy && <section className="card"><PageText p={d.page as unknown as PageJson} /></section>}

      {facts.length > 0 && (
        <section className="card">
          <h3>Fact sheet</h3>
          <p className="fine">FLO.OS opened each source and looked for the quoted words. Facts it couldn&apos;t find there were not given to the writer.</p>
          <div className="scroll-x"><table>
            <thead><tr><th>Fact</th><th>Source</th><th>Found there</th></tr></thead>
            <tbody>{facts.map((f) => (
              <tr key={f.id}>
                <td>{f.text}<div className="fine">“{f.quote}”</div></td>
                <td><a href={f.url} target="_blank" rel="noreferrer">{f.source || f.url}</a></td>
                <td>{f.confirmed ? "Yes" : "No, not used"}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </section>
      )}
    </>
  );
}
