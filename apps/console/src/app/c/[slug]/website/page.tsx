import Link from "next/link";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { ISSUE_INFO } from "@/lib/crawler";
import { approveLabel, fixTarget } from "@/lib/site-edit-labels";
import { crawlNow, setWebsite } from "./actions";
import { approveFix, rejectFix } from "./fixes/actions";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // background crawl runs after the response

const MSG: Record<string, string> = {
  started: "Crawl started. It takes a minute or two; refresh this page to see results.",
  recent: "A crawl finished in the last 10 minutes. Try again shortly.",
  no_url: "Add the website address first.",
  denied: "Only Flo Media staff can change the website address.",
  bad_url: "That doesn't look like a website address (e.g. https://example.com).",
};
const CHANGE: Record<string, string> = {
  added: "New page", removed: "Page removed", content_changed: "Content edited",
  status_changed: "Status changed", seo_changed: "Title/description changed",
};
const when = (iso: string, tz: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz });
const path = (u: string) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };

const FIX_MSG: Record<string, string> = {
  applied: "Approved. The result is shown below and on the Website fixes page.",
  rejected: "Rejected. Nothing on the site was changed.",
  busy: "Base44 is busy building the site right now. Try again in a few minutes.",
  conflict: "Another step is running, or this fix already moved on. Refresh and try again.",
  denied: "Only Flo Media staff can change the website.",
  missing: "That fix wasn't found.",
  failed: "That didn't work. Try again.",
};

type Draft = { id: number; title: string; reason: string | null; page_url: string | null; file_path: string;
  kind: string; edits: { old_text?: string; new_text: string }[] };
type Recent = { id: number; title: string; status: string; error: string | null };

const clip = (t: string, n = 400) => (t.length > n ? t.slice(0, n) + "…" : t);
const box = { whiteSpace: "pre-wrap" as const, fontSize: 13, padding: "4px 8px", borderRadius: 6, margin: "3px 0", overflowWrap: "anywhere" as const };

/** Right-hand panel: drafted website fixes waiting for a person's approval. */
function ApprovalPanel({ slug, drafts, recent, notLive, fix }: {
  slug: string; drafts: Draft[]; recent: Recent[]; notLive: number; fix?: string;
}) {
  const hidden = (name: string, value: string | number) => <input type="hidden" name={name} value={value} />;
  return (
    <aside id="approvals">
      <section className="card">
        <div className="wh">
          <h3>Waiting for your approval{drafts.length ? ` (${drafts.length})` : ""}</h3>
          <Link href={`/c/${slug}/website/fixes`} className="fine">All fixes</Link>
        </div>
        {fix && FIX_MSG[fix] && <p className="banner">{FIX_MSG[fix]}</p>}
        {recent.slice(0, 2).map((r) => (
          <p key={r.id} className="banner">#{r.id} {r.title} failed: {clip(r.error ?? "", 300)}</p>
        ))}
        {notLive > 0 && (
          <p className="fine"><b>{notLive}</b> approved code {notLive === 1 ? "fix is" : "fixes are"} applied but not live yet. <Link href={`/c/${slug}/website/fixes`}>Preview and publish</Link></p>
        )}
        {drafts.length === 0 ? <p className="empty">No drafts waiting. Ask Claude to draft fixes and they show up here.</p> : (
          drafts.map((d) => (
            <div key={d.id} style={{ borderTop: "1px solid #eee", padding: "10px 0" }}>
              <div><b>#{d.id} {d.title}</b></div>
              <div className="fine">{fixTarget(d.kind, d.file_path)}</div>
              {d.reason && <p className="fine" style={{ margin: "4px 0" }}>{d.reason}</p>}
              {d.kind === "create" ? (
                <div style={{ ...box, background: "#e9f7ee" }}>{clip(d.edits[0].new_text)}</div>
              ) : d.edits.slice(0, 2).map((e, i) => (
                <div key={i}>
                  <div style={{ ...box, background: "#fdecec" }}>{clip(e.old_text || "(not set)")}</div>
                  <div style={{ ...box, background: "#e9f7ee" }}>{clip(e.new_text)}</div>
                </div>
              ))}
              {d.edits.length > 2 && <div className="fine">+ {d.edits.length - 2} more changes on the Website fixes page</div>}
              <div className="row" style={{ gap: 8, marginTop: 6 }}>
                <form action={approveFix}>{hidden("slug", slug)}{hidden("id", d.id)}{hidden("from", "website")}<button>{approveLabel(d.kind)}</button></form>
                <form action={rejectFix}>{hidden("slug", slug)}{hidden("id", d.id)}{hidden("from", "website")}<button className="link">Reject</button></form>
              </div>
            </div>
          ))
        )}
        <p className="fine" style={{ marginTop: 8 }}>SEO-setting fixes go live as soon as you approve them. Code fixes are applied and build-checked first; you preview and publish those on the Website fixes page. Every fix can be undone.</p>
      </section>
    </aside>
  );
}

type Page = { url: string; status_code: number | null; title: string | null; word_count: number; issues: string[] };

export default async function Website({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ msg?: string; issue?: string; fix?: string }>;
}) {
  const [{ slug }, { msg, issue, fix }] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  const { supabase } = await requireUser();
  const staff = canOperate(role);
  const tz = client.business_timezone;

  if (!client.website_url) {
    return (
      <>
        <h1>Website</h1>
        <p className="sub">{client.name}</p>
        {msg && MSG[msg] && <p className="banner">{MSG[msg]}</p>}
        <section className="card">
          <h3>Add the website</h3>
          <p className="fine">That's all FLO.OS needs to start. It crawls the site, lists every page, checks for SEO problems and re-checks weekly. Works with any website builder.</p>
          {staff ? (
            <form action={setWebsite} className="row">
              <input type="hidden" name="slug" value={slug} />
              <input name="website_url" placeholder="https://example.com" required style={{ minWidth: 300 }} />
              <button>Save and crawl</button>
            </form>
          ) : <p className="empty">Flo Media will add your website address.</p>}
        </section>
      </>
    );
  }

  const [crawls, pagesQ, changesQ, fixesQ] = await Promise.all([
    supabase.from("website_crawls").select("status, trigger, pages_found, pages_crawled, issues_found, error, finished_at")
      .eq("client_id", client.id).order("finished_at", { ascending: false }).limit(1),
    supabase.from("website_pages").select("url, status_code, title, word_count, issues")
      .eq("client_id", client.id).is("removed_at", null).order("url").limit(1000),
    supabase.from("website_changes").select("url, kind, created_at")
      .eq("client_id", client.id).order("created_at", { ascending: false }).limit(15),
    staff
      ? supabase.from("site_edits").select("id, title, reason, page_url, file_path, kind, edits, status, error, updated_at")
          .eq("client_id", client.id).in("status", ["proposed", "applied", "failed"])
          .order("id", { ascending: true }).limit(100)
      : Promise.resolve({ data: [] }),
  ]);
  const fixRows = (fixesQ.data ?? []) as (Draft & Recent & { updated_at: string })[];
  const drafts = fixRows.filter((r) => r.status === "proposed");
  const notLive = fixRows.filter((r) => r.status === "applied").length;
  const recentFailed = fixRows.filter((r) => r.status === "failed" && Date.now() - Date.parse(r.updated_at) < 86_400_000);
  const panel = staff && (fixRows.length > 0 || fix)
    ? <ApprovalPanel slug={slug} drafts={drafts} recent={recentFailed} notLive={notLive} fix={fix} /> : null;
  const last = crawls.data?.[0];
  const pages = (pagesQ.data ?? []) as Page[];
  const counts = new Map<string, number>();
  for (const p of pages) for (const i of p.issues) counts.set(i, (counts.get(i) ?? 0) + 1);
  const issueRows = [...counts.entries()].sort((a, b) =>
    (ISSUE_INFO[b[0]]?.severity ?? 0) - (ISSUE_INFO[a[0]]?.severity ?? 0) || b[1] - a[1]);
  const shown = issue ? pages.filter((p) => p.issues.includes(issue)) : pages;
  const clean = pages.filter((p) => p.issues.length === 0).length;

  return (
    <div className={panel ? "with-side" : undefined}>
    <div>
      <div className="wh">
        <div>
          <h1>Website</h1>
          <p className="sub" style={{ marginBottom: 8 }}>
            {client.name} · <a href={client.website_url} target="_blank" rel="noreferrer">{client.website_url}</a>
            {staff && <> · <Link href={`/c/${slug}/website/pages`}>Page builder</Link> · <Link href={`/c/${slug}/website/fixes`}>Website fixes</Link></>}
          </p>
        </div>
        <form action={crawlNow}><input type="hidden" name="slug" value={slug} /><button>Crawl now</button></form>
      </div>
      {msg && MSG[msg] && <p className="banner">{MSG[msg]}</p>}

      {!last ? (
        <section className="card"><p className="empty">No crawl yet. Click "Crawl now", or it runs automatically tonight.</p></section>
      ) : (
        <>
          <section className="card">
            <div className="stats">
              <div><span>Pages found</span><strong>{pages.length}</strong></div>
              <div><span>No issues</span><strong>{clean}</strong></div>
              <div><span>With issues</span><strong>{pages.length - clean}</strong></div>
              <div><span>Last crawl</span><strong style={{ fontSize: 16 }}>{when(last.finished_at, tz)}</strong></div>
            </div>
            <p className="fine">
              {last.status === "failed" ? `Last crawl failed: ${last.error}` :
               last.status === "partial" ? `Partial crawl. ${last.error ?? ""}` : "Complete crawl."} Re-checked weekly.
            </p>
          </section>

          <div className="widgets">
            <section className="card">
              <h3>Issues to fix</h3>
              {issueRows.length === 0 ? <p className="empty">No issues found.</p> : (
                <table><tbody>{issueRows.map(([k, n]) => (
                  <tr key={k}>
                    <td><span className={`sev s${ISSUE_INFO[k]?.severity ?? 1}`} />
                      <Link href={`/c/${slug}/website?issue=${k}`}>{ISSUE_INFO[k]?.label ?? k}</Link></td>
                    <td style={{ textAlign: "right" }}>{n} {n === 1 ? "page" : "pages"}</td>
                  </tr>
                ))}</tbody></table>
              )}
            </section>
            <section className="card">
              <h3>Recent changes</h3>
              {(changesQ.data ?? []).length === 0 ? <p className="empty">No changes detected yet. They show up after the next crawl.</p> : (
                <table><tbody>{changesQ.data!.map((c, i) => (
                  <tr key={i}><td>{CHANGE[c.kind] ?? c.kind}<div className="fine">{path(c.url)}</div></td>
                    <td className="fine" style={{ textAlign: "right" }}>{when(c.created_at, tz)}</td></tr>
                ))}</tbody></table>
              )}
            </section>
          </div>

          <section className="card">
            <div className="wh">
              <h3>{issue ? `Pages: ${ISSUE_INFO[issue]?.label ?? issue}` : "All pages"}</h3>
              {issue && <Link href={`/c/${slug}/website`} className="fine">Show all</Link>}
            </div>
            <div className="scroll-x">
              <table>
                <thead><tr><th>Page</th><th>Status</th><th>Title</th><th>Words</th><th>Issues</th></tr></thead>
                <tbody>{shown.slice(0, 300).map((p) => (
                  <tr key={p.url}>
                    <td><a href={p.url} target="_blank" rel="noreferrer">{path(p.url)}</a></td>
                    <td>{p.status_code ?? "—"}</td>
                    <td>{p.title ?? <span className="empty">none</span>}</td>
                    <td>{p.word_count}</td>
                    <td>{p.issues.length || ""}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
    {panel}
    </div>
  );
}
