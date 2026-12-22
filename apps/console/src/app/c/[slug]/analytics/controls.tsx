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

/** A period picker that switches as soon as a value is picked. */
export function AutoSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}

export type SortCol = { label: string; num?: boolean };
export type SortRow = { key: string; cells: React.ReactNode[]; values: (number | string | null)[] };

/** A table whose columns sort on click: first click largest first, second click smallest first. */
export function SortTable({ cols, rows, foot, className = "num" }: {
  cols: SortCol[]; rows: SortRow[]; foot?: React.ReactNode; className?: string;
}) {
  const [sort, setSort] = useState<{ col: number; desc: boolean } | null>(null);
  const sorted = sort == null ? rows : [...rows].sort((a, b) => {
    const x = a.values[sort.col], y = b.values[sort.col];
    if (x == null && y == null) return 0;
    if (x == null) return 1; // blanks always last
    if (y == null) return -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return sort.desc ? -c : c;
  });
  const click = (i: number) => setSort((s) => {
    if (!s || s.col !== i) return { col: i, desc: cols[i].num !== false && i > 0 };
    return { col: i, desc: !s.desc };
  });
  return (
    <div className="scroll-x"><table className={className}>
      <thead><tr>{cols.map((c, i) => (
        <th key={c.label} aria-sort={sort?.col === i ? (sort.desc ? "descending" : "ascending") : undefined}>
          <button type="button" className="sort" onClick={() => click(i)} title="Sort">
            {c.label}<span className="arrow">{sort?.col === i ? (sort.desc ? " ▼" : " ▲") : " ↕"}</span>
          </button>
        </th>
      ))}</tr></thead>
      <tbody>
        {sorted.map((r) => <tr key={r.key}>{r.cells.map((c, i) => <td key={i}>{c}</td>)}</tr>)}
        {foot}
      </tbody>
    </table></div>
  );
}

type SpendKey = "hide" | "blended" | "ad_only";

/**
 * Hide spend and the CPL mode switch instantly: every version is already on the page and the choice
 * is saved in the background, so the next visit opens the same way.
 */
export function SpendViews({ initial, views, save, printTitle, left, under }: {
  initial: SpendKey; views: Partial<Record<SpendKey, React.ReactNode>>; left?: React.ReactNode; under?: React.ReactNode;
  save: (choice: { hide_spend: boolean; cpl_mode: "blended" | "ad_only" }) => Promise<boolean>;
  printTitle: string;
}) {
  const [cur, setCur] = useState<SpendKey>(initial);
  const [mode, setMode] = useState<"blended" | "ad_only">(initial === "ad_only" ? "ad_only" : "blended");
  const go = (next: SpendKey) => {
    setCur(next);
    const m = next === "hide" ? mode : next;
    if (next !== "hide") setMode(next);
    void save({ hide_spend: next === "hide", cpl_mode: m });
  };
  const canSpend = views.blended != null;
  return (
    <>
      <div className="wh no-print">
      {left ?? <span />}
      <div className="row spend-bar">
        {canSpend && cur !== "hide" && (
          <div className="seg">
            <button className={cur === "blended" ? "on" : ""} onClick={() => go("blended")}>Blended</button>
            <button className={cur === "ad_only" ? "on" : ""} onClick={() => go("ad_only")}>Ad spend only</button>
          </div>
        )}
        {canSpend && <button className="secondary" onClick={() => go(cur === "hide" ? mode : "hide")}>{cur === "hide" ? "Show spend" : "Hide spend"}</button>}
        <PrintButton title={printTitle} />
      </div>
      </div>
      {under}
      {(Object.keys(views) as SpendKey[]).map((k) => (
        <div key={k} className={k === cur ? "" : "v-off"}>{views[k]}</div>
      ))}
    </>
  );
}
