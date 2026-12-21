import Link from "next/link";
import { approveLabel, fixTarget } from "@/lib/site-edit-labels";
import { notFound } from "next/navigation";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { listCheckpoints, unpublishedOthers } from "@/lib/base44";
import { base44Token } from "@/lib/site-edits";
import { whenIn } from "@/lib/time";
import { approveFix, previewSite, publishFixes, rejectFix, resetFix, undoFix } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // applying, publishing and undoing wait for Base44

const MSG: Record<string, string> = {
  applied: "Done. Check the result below: if it says Applied, preview the site, then publish when you're happy.",
  rejected: "Rejected. Nothing on the site was changed.",
  published: "Publish finished. Check the result below.",
  undone: "Undo finished. Check the result below.",
  reset: "Reset. Check the site in Base44 before trying again.",
  nothing: "There are no applied fixes to publish.",
  busy: "Base44 is busy building the site right now. Try again in a few minutes.",
  conflict: "Another step is running, or this fix already moved on. Refresh and try again.",
  not_connected: "Connect the website on the Integrations page first.",
  preview_failed: "Base44 didn't give a preview link. Try again, or open the site in Base44.",
  missing: "That fix wasn't found.",
  denied: "Only Flo Media staff can change the website.",
  failed: "That didn't work. Try again.",
};

type Fix = {
  id: number; title: string; reason: string | null; page_url: string | null; file_path: string;
  edits: { old_text: string; new_text: string }[]; status: string; proposed_by: string; created_at: string;
  approved_at: string | null; applied_at: string | null; published_at: string | null; undone_at: string | null;
  rejected_at: string | null; updated_at: string; diff: string | null; error: string | null; kind: "edit" | "create" | "seo";
};

const LABEL: Record<string, string> = {
  proposed: "Waiting for approval", rejected: "Rejected", applying: "Applying…", applied: "Applied · not live yet",
  publishing: "Publishing…", published: "Live", undoing: "Undoing…", undone: "Undone", failed: "Failed",
};
const PILL: Record<string, string> = {
  proposed: "pending", applied: "pending", published: "active", failed: "failed", applying: "running",
  publishing: "running", undoing: "running",
};
const box = { whiteSpace: "pre-wrap" as const, fontSize: 13, padding: "6px 10px", borderRadius: 6, margin: "4px 0", overflowWrap: "anywhere" as const };

function FixCard({ f, slug, tz }: { f: Fix; slug: string; tz: string }) {
  const stuck = ["applying", "publishing", "undoing"].includes(f.status) && Date.now() - Date.parse(f.updated_at) > 10 * 60_000;
  const hidden = (name: string, value: string | number) => <input type="hidden" name={name} value={value} />;
  return (
    <section className="card" id={`fix-${f.id}`}>
      <h3>#{f.id} · {f.title} <span className={`pill ${PILL[f.status] ?? ""}`}>{LABEL[f.status] ?? f.status}</span></h3>
      <p className="fine">
        {f.page_url ? <>Page: <a href={f.page_url} target="_blank" rel="noreferrer">{f.page_url}</a> · </> : null}
        {fixTarget(f.kind, f.file_path)} · Drafted by {f.proposed_by} {whenIn(f.created_at, tz)}
        {f.published_at ? ` · Live since ${whenIn(f.published_at, tz)}` : f.applied_at ? ` · Applied ${whenIn(f.applied_at, tz)}` : ""}
        {f.undone_at ? ` · Undone ${whenIn(f.undone_at, tz)}` : ""}
      </p>
      {f.reason && <p>{f.reason}</p>}
      {f.error && <p className="banner">{f.error}</p>}

      {f.kind === "create" ? (
        <details open={f.edits[0].new_text.length < 1500}>
          <summary className="fine">New file ({f.edits[0].new_text.split("\n").length} lines)</summary>
          <pre style={{ ...box, background: "#e9f7ee", maxHeight: 480, overflow: "auto" }}>{f.edits[0].new_text}</pre>
        </details>
      ) : f.edits.map((e, i) => (
        <div key={i} style={{ margin: "8px 0" }}>
          <div className="fine">Change {f.edits.length > 1 ? `${i + 1} of ${f.edits.length}` : ""}: now</div>
          <div style={{ ...box, background: "#fdecec" }}>{e.old_text || "(not set)"}</div>
          <div className="fine">becomes</div>
          <div style={{ ...box, background: "#e9f7ee" }}>{e.new_text}</div>
        </div>
      ))}
      {f.diff && (
        <details><summary className="fine">Exact change made in Base44</summary><pre style={{ ...box, background: "#f6f6f6" }}>{f.diff}</pre></details>
      )}

      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        {f.status === "proposed" && (
          <>
            <form action={approveFix}>{hidden("slug", slug)}{hidden("id", f.id)}<button>{approveLabel(f.kind)}</button></form>
            <form action={rejectFix}>{hidden("slug", slug)}{hidden("id", f.id)}<button className="link">Reject</button></form>
          </>
        )}
        {(f.status === "applied" || f.status === "published") && (
          <form action={undoFix}>{hidden("slug", slug)}{hidden("id", f.id)}
            <button className="link">{f.kind === "seo" ? "Undo (live right away)" : f.status === "published" ? "Undo (publishes the site again)" : "Undo"}</button>
          </form>
        )}
        {stuck && <form action={resetFix}>{hidden("slug", slug)}{hidden("id", f.id)}<button className="link">This step never finished: reset it</button></form>}
      </div>
    </section>
  );
}

export default async function WebsiteFixes({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ msg?: string }>;
}) {
  const [{ slug }, { msg }] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  if (!canOperate(role)) notFound();   // website editing is staff work
  const { supabase } = await requireUser();
  const tz = client.business_timezone;

  const [{ data: conn }, { data: rows, error }] = await Promise.all([
    supabase.from("connections").select("id, status, external_account_id")
      .eq("client_id", client.id).eq("provider", "base44").eq("status", "active").limit(1).maybeSingle(),
    supabase.from("site_edits")
      .select("id, title, reason, page_url, file_path, edits, status, proposed_by, created_at, approved_at, applied_at, published_at, undone_at, rejected_at, updated_at, diff, error, kind")
      .eq("client_id", client.id).order("id", { ascending: false }).limit(200),
  ]);
  if (error) throw new Error(error.message);
  const fixes = (rows ?? []) as Fix[];
  const waiting = fixes.filter((f) => ["proposed", "applying", "undoing", "publishing"].includes(f.status));
  const applied = fixes.filter((f) => f.status === "applied");
  const live = fixes.filter((f) => f.status === "published");
  const past = fixes.filter((f) => ["rejected", "undone", "failed"].includes(f.status));

  // Work saved in Base44 by someone else that isn't live yet would go live with a publish.
  let others: { name: string; by: string; at: string }[] = [];
  let othersUnknown = false;
  if (conn && applied.length > 0) {
    try {
      const { appId, token } = await base44Token(conn.id);
      others = unpublishedOthers(await listCheckpoints(token, appId)).after
        .map((c) => ({ name: c.name ?? "(unnamed)", by: c.created_by ?? "someone", at: c.created_date ?? "" }));
    } catch { othersUnknown = true; }
  }

  return (
    <>
      <h1>Website fixes</h1>
      <p className="sub">{client.name} · <Link href={`/c/${slug}/website`}>Website inventory</Link></p>
      {msg && MSG[msg] && <p className="banner">{MSG[msg]}</p>}

      {!conn ? (
        <section className="card"><p className="empty">The website isn&apos;t connected for editing. <Link href={`/c/${slug}/integrations#base44`}>Connect it on Integrations</Link>.</p></section>
      ) : (
        <section className="card">
          <h3>How this works</h3>
          <p className="fine">1. Each fix below waits for your approval. 2. <b>Approve and apply</b> saves a restore point in Base44, makes only the change shown, and builds the site to check it still works (if not, the change is taken back out); the live site stays the same. 3. <b>Preview</b> the site, then <b>Publish</b> to take every applied fix live together. Any fix can be undone. SEO-setting fixes are the exception to steps 2–3: Base44 has no draft for settings, so they go live the moment you approve them.</p>
          <div className="row" style={{ gap: 8 }}>
            <form action={previewSite} target="_blank"><input type="hidden" name="slug" value={slug} /><button className="link">Preview the site (opens Base44&apos;s preview)</button></form>
          </div>
        </section>
      )}

      {applied.length > 0 && (
        <section className="card">
          <h3>Ready to publish: {applied.length} applied {applied.length === 1 ? "fix" : "fixes"}</h3>
          {others.length > 0 && (
            <div className="banner">
              Base44 also has {others.length} saved {others.length === 1 ? "change" : "changes"} made outside FLO.OS that {others.length === 1 ? "isn't" : "aren't"} live yet. Publishing takes {others.length === 1 ? "it" : "them"} live too:
              <ul>{others.slice(0, 8).map((o, i) => <li key={i}>{o.name} ({o.by}{o.at ? `, ${whenIn(o.at, tz)}` : ""})</li>)}</ul>
              Check with whoever made {others.length === 1 ? "it" : "them"} before publishing.
            </div>
          )}
          {othersUnknown && <p className="fine">Couldn&apos;t check Base44 for other unpublished changes.</p>}
          <form action={publishFixes}><input type="hidden" name="slug" value={slug} /><button>Publish the site</button></form>
        </section>
      )}

      {waiting.length === 0 && applied.length === 0 && live.length === 0 && past.length === 0 && conn && (
        <section className="card"><p className="empty">No fixes yet. Ask Claude to draft some, and they&apos;ll show up here for your approval.</p></section>
      )}
      {waiting.map((f) => <FixCard key={f.id} f={f} slug={slug} tz={tz} />)}
      {applied.map((f) => <FixCard key={f.id} f={f} slug={slug} tz={tz} />)}
      {live.length > 0 && <h2>Live</h2>}
      {live.map((f) => <FixCard key={f.id} f={f} slug={slug} tz={tz} />)}
      {past.length > 0 && <h2>History</h2>}
      {past.map((f) => <FixCard key={f.id} f={f} slug={slug} tz={tz} />)}
    </>
  );
}
