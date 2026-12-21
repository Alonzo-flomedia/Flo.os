import Link from "next/link";
import { disconnectBase44 } from "@/app/c/[slug]/integrations/base44-actions";
import { Base44ConnectForm } from "@/components/Base44ConnectForm";

export type Base44Conn = { id: string; status: "pending" | "active" | "error" | "disabled"; external_account_id: string };

const MESSAGES: Record<string, string> = {
  connected: "Connected. Nothing on the site was changed. Fixes appear on the Website fixes page for your approval.",
  disconnected: "Disconnected. The token was deleted; fixes already made stay on the site.",
  denied: "Only Flo Media staff can connect the website.",
  failed: "That didn't work. Try again.",
};

/** Level 3 of the website connections (ADR 0004 / 0008). */
export function Base44Card({ slug, staff, conn, open, msg }: {
  slug: string; staff: boolean; conn: Base44Conn | null; open: number; msg?: string;
}) {
  const live = conn && conn.status !== "disabled";
  return (
    <div className={`level ${live ? "on" : ""}`} id="base44">
      <b>Level 3 · Website editing (Base44)</b>{" "}
      <span className={`pill ${live ? "active" : "pending"}`}>{live ? "Connected" : "Not connected"}</span>
      <p className="fine">FLO.OS drafts title, description and content fixes. Each one waits for your approval, you preview it, and only then publish it. Every fix can be undone. Sign-in, forms&apos; code and site settings can&apos;t be touched.</p>
      {msg && MESSAGES[msg] && <p className="fine"><b>{MESSAGES[msg]}</b></p>}
      {!live ? (
        staff ? <Base44ConnectForm slug={slug} /> : <p className="fine">Flo Media connects this for you.</p>
      ) : staff ? (
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <Link href={`/c/${slug}/website/fixes`}>Website fixes{open ? ` (${open} waiting)` : ""}</Link>
          <a href={`https://app.base44.com/apps/${conn.external_account_id}/editor/preview`} target="_blank" rel="noreferrer">Open in Base44</a>
          <form action={disconnectBase44}>
            <input type="hidden" name="slug" value={slug} /><input type="hidden" name="connection" value={conn.id} />
            <button className="link">Disconnect</button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
