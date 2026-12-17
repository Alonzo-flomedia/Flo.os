import { getClientContext } from "@/lib/access";

const money = (n: number | null) =>
  n == null ? "Not set" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

export default async function Overview({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { client } = await getClientContext(slug);

  return (
    <>
      <h1>{client.name}</h1>
      <p className="sub">Overview</p>

      <section className="card">
        <h3>Performance</h3>
        <p className="empty">
          No metrics yet. KPIs appear once ingestion, the lead ledger and reconciliation checks are live
          (Phase 1). Nothing on this screen is estimated or sample data.
        </p>
      </section>

      <section className="card">
        <h3>Client profile</h3>
        <dl className="facts">
          <dt>Business timezone</dt><dd>{client.business_timezone}</dd>
          <dt>Trades</dt><dd>{client.trades.length ? client.trades.join(", ") : "Not set"}</dd>
          <dt>Service ZIPs</dt><dd>{client.service_zips.length ? client.service_zips.join(", ") : "Not set"}</dd>
          <dt>Monthly budget cap</dt><dd>{money(client.monthly_budget_cap)}</dd>
        </dl>
      </section>
    </>
  );
}
