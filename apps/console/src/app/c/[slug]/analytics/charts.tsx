"use client";
import { PALETTE } from "@/lib/reporting";
import {
  Bar, BarChart, CartesianGrid, Cell, LabelList, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

const usd0 = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const usd = (n: number) => (Math.abs(n) >= 1000 ? usd0(n) : `$${n.toFixed(2)}`);

type Slice = { name: string; value: number; color: string };

export function SourcePies({ leads, sold, hideSold }: { leads: Slice[]; sold: Slice[]; hideSold?: boolean }) {
  const pie = (title: string, data: Slice[], money: boolean) => (
    <div className="chart-box">
      <h4 className="label">{title}</h4>
      {data.length === 0 ? <p className="empty">Nothing in this period.</p> : (
        <ResponsiveContainer width="100%" height={240}>
          <PieChart>
            <Pie data={data} dataKey="value" nameKey="name" outerRadius={80} isAnimationActive={false}
              label={({ percent }) => (percent > 0.06 ? `${Math.round(percent * 100)}%` : "")} labelLine={false}>
              {data.map((d) => <Cell key={d.name} fill={d.color} />)}
            </Pie>
            <Tooltip formatter={(v: number) => (money ? usd0(v) : v)} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
          </PieChart>
        </ResponsiveContainer>
      )}
    </div>
  );
  return <div className="widgets">{pie("Leads by source", leads, false)}{!hideSold && pie("Jobs sold ($) by source", sold, true)}</div>;
}

export function TrendChart({ data, showSpend }: { data: { label: string; leads: number; spend: number; cpa: number }[]; showSpend: boolean }) {
  return (
    <ResponsiveContainer width="100%" height={280}>
      <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke="#e3e3de" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
        <YAxis yAxisId="left" tick={{ fontSize: 11 }} allowDecimals={false} />
        {showSpend && <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11 }} tickFormatter={usd0} />}
        <Tooltip formatter={(v: number, name: string) => (name === "Leads" ? v : usd(v))} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Line yAxisId="left" type="monotone" dataKey="leads" name="Leads" stroke="#1c1c1a" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
        {showSpend && <Line yAxisId="right" type="monotone" dataKey="spend" name="Spend" stroke="#e07a1f" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />}
        {showSpend && <Line yAxisId="right" type="monotone" dataKey="cpa" name="Blended CPA" stroke="#1f5eff" strokeWidth={3} dot={{ r: 4 }} isAnimationActive={false} />}
      </LineChart>
    </ResponsiveContainer>
  );
}

type WeekTipProps = { active?: boolean; label?: string; payload?: { name?: string; value?: number; color?: string; payload?: Record<string, number | string> }[] };

/** Hovering a week: "Week of Oct 18 · 19 leads", then each source, largest first. */
function WeekTip({ active, label, payload }: WeekTipProps) {
  if (!active || !payload?.length) return null;
  const total = Number(payload[0].payload?._total ?? 0);
  const items = payload.filter((p) => Number(p.value) > 0).sort((a, b) => Number(b.value) - Number(a.value));
  return (
    <div className="wk-tip">
      <b>Week of {label} · Total: {total} lead{total === 1 ? "" : "s"}</b>
      {items.map((p) => <div key={p.name} className="i"><i style={{ background: p.color }} />{p.name}: {p.value}</div>)}
    </div>
  );
}

export function WeeklyBars({ data, series }: { data: Record<string, number | string>[]; series: { key: string; name: string; color: string }[] }) {
  const rows = data.map((d) => ({ ...d, _total: series.reduce((a, x) => a + Number(d[x.key] ?? 0), 0) }));
  return (
    <ResponsiveContainer width="100%" height={340}>
      <BarChart data={rows} margin={{ top: 22, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke="#e3e3de" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
        <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
        <Tooltip content={<WeekTip />} cursor={{ fill: "rgba(0,0,0,0.05)" }} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} name={s.name} stackId="a" fill={s.color} isAnimationActive={false}>
            {i === series.length - 1 && <LabelList dataKey="_total" position="top" style={{ fontSize: 11, fill: "#555" }} />}
          </Bar>
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}
