"use client";
import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

// FLO.OS palette: distinct, readable on white, same order everywhere so a source keeps its color.
export const PALETTE = ["#1f5eff", "#e07a1f", "#1e7a3c", "#b42318", "#7a4ddb", "#0f8a8a", "#c2418f", "#6b6b66", "#a15c00", "#3d8bfd", "#5c7c2a", "#8c5a3c", "#4b5563", "#d4a017", "#2f4858"];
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

export function WeeklyBars({ data, series }: { data: Record<string, number | string>[]; series: { key: string; name: string; color: string }[] }) {
  return (
    <ResponsiveContainer width="100%" height={300}>
      <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke="#e3e3de" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
        <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
        <Tooltip />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        {series.map((s) => <Bar key={s.key} dataKey={s.key} name={s.name} stackId="a" fill={s.color} isAnimationActive={false} />)}
      </BarChart>
    </ResponsiveContainer>
  );
}
