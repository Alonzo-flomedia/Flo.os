"use client";
import { useRef, useState } from "react";

export function PrintButton({ title }: { title: string }) {
  return (
    <button className="secondary no-print" onClick={() => {
      const old = document.title;
      document.title = title;
      window.print();
      document.title = old;
    }}>Print / Save PDF</button>
  );
}

/** By Lead Source / By Salesperson. Both render; the hidden one still prints. */
export function DimTabs({ source, sales }: { source: React.ReactNode; sales: React.ReactNode | null }) {
  const [dim, setDim] = useState<"source" | "sales">("source");
  return (
    <>
      {sales && (
        <div className="seg no-print" role="tablist">
          <button role="tab" aria-selected={dim === "source"} className={dim === "source" ? "on" : ""} onClick={() => setDim("source")}>By lead source</button>
          <button role="tab" aria-selected={dim === "sales"} className={dim === "sales" ? "on" : ""} onClick={() => setDim("sales")}>By salesperson</button>
        </div>
      )}
      <div className={dim === "source" ? "" : "screen-hidden"}><div className="print-only print-title">By lead source</div>{source}</div>
      {sales && <div className={`print-break ${dim === "sales" ? "" : "screen-hidden"}`}><div className="print-only print-title">By salesperson</div>{sales}</div>}
    </>
  );
}

export type WonRow = { key: string; number: string | null; url: string | null; customer: string; month: string | null; rep: string; source: string; sold: string };

/** A clickable count that opens the list of won jobs behind it. */
export function WonJobs({ label, title, rows, total }: { label: React.ReactNode; title: string; rows: WonRow[]; total: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button className="link-strong" onClick={() => ref.current?.showModal()} title="See these jobs">{label}</button>
      <dialog ref={ref} className="dlg" onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
        <div className="wh"><h3>{title}</h3><button className="secondary" onClick={() => ref.current?.close()}>Close</button></div>
        {rows.length === 0 ? <p className="empty">No won jobs.</p> : (
          <div className="scroll-x"><table>
            <thead><tr><th>Job #</th><th>Customer</th>{rows.some((r) => r.month) && <th>Month</th>}<th>Sales rep</th><th>Source</th><th style={{ textAlign: "right" }}>Sold</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.number ?? "—"}</a> : (r.number ?? "—")}</td>
                  <td>{r.customer}</td>{rows.some((x) => x.month) && <td>{r.month}</td>}<td>{r.rep}</td><td>{r.source}</td>
                  <td style={{ textAlign: "right" }}>{r.sold}</td>
                </tr>
              ))}
              <tr><td colSpan={rows.some((r) => r.month) ? 5 : 4}><b>{rows.length} job{rows.length === 1 ? "" : "s"}</b></td><td style={{ textAlign: "right" }}><b>{total}</b></td></tr>
            </tbody>
          </table></div>
        )}
      </dialog>
    </>
  );
}
