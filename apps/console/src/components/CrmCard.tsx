import { connectCrm, disconnectCrm, syncCrmNow } from "@/app/c/[slug]/integrations/actions";

export type CrmConn = {
  id: string; status: "pending" | "active" | "error" | "disabled";
  last_synced_at: string | null; last_error: string | null;
};
export type CrmReport = {
  jobs_read?: number; leads?: number; child_jobs_folded?: number; without_source?: number;
  removed?: number; possible_splits?: string[][];
};

const MESSAGES: Record<string, string> = {
  connected: "Connected. The first sync is running and takes a minute or two; refresh to see it.",
  started: "Sync started. Refresh in a minute or two.",
  recent: "It synced less than 5 minutes ago. Try again shortly.",
  disconnected: "Disconnected. The key was deleted; leads already synced stay in the ledger.",
  bad_key: "JobTread didn't accept that key. Check it and try again.",
  no_key: "Paste the grant key first.",
  denied: "Only Flo Media staff can change the CRM connection.",
  failed: "That didn't work. Try again.",
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US") : "never");

export function CrmCard({ slug, staff, conn, report, groups, msg }: {
  slug: string; staff: boolean; conn: CrmConn | null; report: CrmReport | null; groups: number; msg?: string;
}) {
  const live = conn && conn.status !== "disabled";
  return (
    <section className="card" id="crm">
      <h3>CRM</h3>
      <p className="fine">Where the client's leads, estimates and signed contracts live. Each CRM job becomes a lead in the Lead ledger, with its appointment and approved contracts, every night. Read-only: nothing in the CRM is changed.</p>
      {msg && MESSAGES[msg] && <p className="fine"><b>{MESSAGES[msg]}</b></p>}

      {!live ? (
        <div className="level">
          <b>JobTread</b> <span className="pill pending">Not connected</span>
          {staff ? (
            <form action={connectCrm} className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <input type="hidden" name="slug" value={slug} />
              <input name="grant_key" type="password" autoComplete="off" required minLength={10}
                     placeholder="JobTread grant key" aria-label="JobTread grant key" style={{ minWidth: 280 }} />
              <button>Connect</button>
            </form>
          ) : <p className="fine">Flo Media connects this.</p>}
          {staff && <p className="fine">Create a new grant key in JobTread for FLO.OS and paste it here. It is checked with JobTread, then stored encrypted and never shown again.</p>}
        </div>
      ) : (
        <div className={`level ${conn.status === "active" ? "on" : ""}`}>
          <b>JobTread</b> <span className={`pill ${conn.status}`}>{conn.status === "active" ? "Connected" : conn.status}</span>
          <p className="fine">Last sync: {when(conn.last_synced_at)}{conn.last_error ? ` · Last error: ${conn.last_error}` : ""}</p>
          {staff && report && (
            <p className="fine">
              {report.jobs_read ?? 0} jobs read → {report.leads ?? 0} leads
              {report.child_jobs_folded ? ` · ${report.child_jobs_folded} split jobs counted with their main job` : ""}
              {report.without_source ? ` · ${report.without_source} with no source set (shown as "Not set in CRM")` : ""}
              {report.removed ? ` · ${report.removed} removed (deleted in the CRM or now part of a group)` : ""}
              {` · ${groups} job group${groups === 1 ? "" : "s"}`}
            </p>
          )}
          {staff && report?.possible_splits && report.possible_splits.length > 0 && (
            <p className="fine">Possibly one deal split into several jobs (same address): {report.possible_splits.map((s) => `#${s.join(", #")}`).join(" · ")}. If so, group them so the deal counts once.</p>
          )}
          {staff && (
            <div className="row" style={{ gap: 8 }}>
              <form action={syncCrmNow}><input type="hidden" name="slug" value={slug} /><button className="secondary">Sync now</button></form>
              <form action={disconnectCrm}>
                <input type="hidden" name="slug" value={slug} /><input type="hidden" name="connection" value={conn.id} />
                <button className="link">Disconnect</button>
              </form>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
