import type { Connection, SyncRun } from "@flo-os/contracts";
import { canOperate, getClientContext, requireUser } from "@/lib/access";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US") : "Never");

export default async function Integrations({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { client, role } = await getClientContext(slug);

  if (!canOperate(role)) {
    return (
      <>
        <h1>Integrations</h1>
        <p className="sub">Connections are managed by Flo Media and aren't shown to client owners.</p>
      </>
    );
  }

  const { supabase } = await requireUser();
  const [conns, runs] = await Promise.all([
    supabase.from("connections")
      .select("id, client_id, provider, external_account_id, status, last_synced_at, last_error")
      .eq("client_id", client.id).order("provider"),
    supabase.from("sync_runs")
      .select("id, client_id, connection_id, status, records_read, records_written, error, started_at, finished_at")
      .eq("client_id", client.id).order("created_at", { ascending: false }).limit(20),
  ]);
  if (conns.error) throw new Error(conns.error.message);
  if (runs.error) throw new Error(runs.error.message);
  const connections = (conns.data ?? []) as Connection[];
  const syncRuns = (runs.data ?? []) as SyncRun[];
  const providerOf = new Map(connections.map((c) => [c.id, c.provider]));

  return (
    <>
      <h1>Integrations</h1>
      <p className="sub">{client.name} · read-only in this release; onboarding is done by Flo Media.</p>

      <section className="card">
        <h3>Connections</h3>
        {connections.length === 0 ? <p className="empty">No connections yet.</p> : (
          <table>
            <thead><tr><th>Provider</th><th>Account</th><th>Status</th><th>Last sync</th><th>Last error</th></tr></thead>
            <tbody>
              {connections.map((c) => (
                <tr key={c.id}>
                  <td>{c.provider}</td><td>{c.external_account_id}</td>
                  <td><span className={`pill ${c.status}`}>{c.status}</span></td>
                  <td>{when(c.last_synced_at)}</td><td>{c.last_error ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h3>Recent sync runs</h3>
        {syncRuns.length === 0 ? <p className="empty">No sync runs yet.</p> : (
          <table>
            <thead><tr><th>Provider</th><th>Status</th><th>Read</th><th>Written</th><th>Started</th><th>Error</th></tr></thead>
            <tbody>
              {syncRuns.map((r) => (
                <tr key={r.id}>
                  <td>{providerOf.get(r.connection_id) ?? "—"}</td>
                  <td><span className={`pill ${r.status}`}>{r.status}</span></td>
                  <td>{r.records_read}</td><td>{r.records_written}</td>
                  <td>{when(r.started_at)}</td><td>{r.error ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
