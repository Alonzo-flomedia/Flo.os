import { disconnectCallRail, syncCallRailNow } from "@/app/c/[slug]/integrations/callrail-actions";
import { CallRailConnectForm } from "@/components/CallRailConnectForm";
import { whenIn } from "@/lib/time";

export type CallRailConn = {
  id: string; status: "pending" | "active" | "error" | "disabled";
  last_synced_at: string | null; last_error: string | null;
};
export type CallRailReport = { from?: string; to?: string; calls?: number; removed?: number };

const MESSAGES: Record<string, string> = {
  connected: "Connected. The first sync reads the last 12 months of calls and takes a minute or two; refresh to see it.",
  started: "Sync started. Refresh in a minute or two.",
  recent: "It synced less than 5 minutes ago. Try again shortly.",
  disconnected: "Disconnected. The key was deleted; calls already synced stay.",
  denied: "Only Flo Media staff can change the CallRail connection.",
  failed: "That didn't work. Try again.",
};

export function CallRailCard({ slug, staff, conn, report, stored, tz, msg }: {
  slug: string; staff: boolean; conn: CallRailConn | null; report: CallRailReport | null;
  stored: number; tz: string; msg?: string;
}) {
  const live = conn && conn.status !== "disabled";
  return (
    <section className="card" id="callrail">
      <h3>Call tracking</h3>
      <p className="fine">Every tracked call and the ad, search or page that drove it, every night. Shown on the Lead ledger page. Calls are kept separate from leads so nobody is counted twice. Read-only, and no caller names, numbers or recordings are copied into FLO.OS.</p>
      {msg && MESSAGES[msg] && <p className="fine"><b>{MESSAGES[msg]}</b></p>}

      {!live ? (
        <div className="level">
          <b>CallRail</b> <span className="pill pending">Not connected</span>
          {staff ? <CallRailConnectForm slug={slug} />
            : <p className="fine">Flo Media connects this for you.</p>}
        </div>
      ) : (
        <div className={`level ${conn.status === "active" ? "on" : ""}`}>
          <b>CallRail</b> <span className={`pill ${conn.status}`}>{conn.status === "active" ? "Connected" : conn.status}</span>
          <p className="fine">Last sync: {whenIn(conn.last_synced_at, tz, "never")}{conn.last_error ? ` · Last error: ${conn.last_error}` : ""}</p>
          <p className="fine">
            {stored.toLocaleString("en-US")} calls stored
            {staff && report?.from ? ` · last sync read ${report.calls ?? 0} calls from ${report.from} to ${report.to}` : ""}
            {staff && report?.removed ? ` · ${report.removed} deleted in CallRail, removed here` : ""}
          </p>
          {staff && (
            <div className="row" style={{ gap: 8 }}>
              <form action={syncCallRailNow}><input type="hidden" name="slug" value={slug} /><button>Sync now</button></form>
              <form action={disconnectCallRail}>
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
