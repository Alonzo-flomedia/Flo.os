import Link from "next/link";
import type { Connection, SyncRun } from "@flo-os/contracts";
import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { AccountCards, OTHER, PAID_MEDIA } from "@/components/AccountCards";
import { CrmCard, type CrmConn, type CrmReport } from "@/components/CrmCard";
import { CallRailCard, type CallRailConn, type CallRailReport } from "@/components/CallRailCard";
import { Base44Card, type Base44Conn } from "@/components/Base44Card";
import { whenIn } from "@/lib/time";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // "Connect" and "Sync now" run the CRM / CallRail sync after the response

export default async function Integrations({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ crm?: string; callrail?: string; base44?: string }>;
}) {
  const { slug } = await params;
  const { crm: crmMsg, callrail: callrailMsg, base44: base44Msg } = await searchParams;
  const { client, role } = await getClientContext(slug);
  const staff = canOperate(role);

  const { supabase } = await requireUser();
  const [{ data: google }, { data: crawl }, { data: crm }, { count: groupCount }, { data: callrail }, { count: callCount }] = await Promise.all([
    supabase.from("connections").select("provider, status").eq("client_id", client.id).in("provider", ["search_console", "ga4"]),
    supabase.from("website_crawls").select("finished_at, status").eq("client_id", client.id)
      .order("finished_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("connections").select("id, status, last_synced_at, last_error")
      .eq("client_id", client.id).eq("provider", "jobtread").order("created_at").limit(1).maybeSingle(),
    supabase.from("crm_job_groups").select("id", { count: "exact", head: true }).eq("client_id", client.id).eq("active", true),
    supabase.from("connections").select("id, status, last_synced_at, last_error")
      .eq("client_id", client.id).eq("provider", "callrail").order("created_at").limit(1).maybeSingle(),
    supabase.from("calls").select("id", { count: "exact", head: true }).eq("client_id", client.id),
  ]);
  const [{ data: base44 }, { count: openFixes }] = await Promise.all([
    supabase.from("connections").select("id, status, external_account_id")
      .eq("client_id", client.id).eq("provider", "base44").order("created_at").limit(1).maybeSingle(),
    // Staff-only table (RLS): owners get 0.
    supabase.from("site_edits").select("id", { count: "exact", head: true }).eq("client_id", client.id).eq("status", "proposed"),
  ]);
  // Sync runs are staff-only (RLS); owners simply get no report.
  const { data: lastRun } = crm
    ? await supabase.from("sync_runs").select("cursor_after").eq("connection_id", crm.id).eq("status", "succeeded")
        .order("finished_at", { ascending: false }).limit(1).maybeSingle()
    : { data: null };
  const { data: lastCallRun } = callrail
    ? await supabase.from("sync_runs").select("cursor_after").eq("connection_id", callrail.id).eq("status", "succeeded")
        .order("finished_at", { ascending: false }).limit(1).maybeSingle()
    : { data: null };
  const gOn = (p: string) => (google ?? []).some((c) => c.provider === p && c.status === "active");

  const levels = (
    <section className="card">
      <h3>Website connections</h3>
      <p className="fine">Only the website address is required. The rest is optional and can be added any time.</p>

      <div className={`level ${client.website_url ? "on" : ""}`}>
        <b>Level 1 · Website address</b> <span className={`pill ${client.website_url ? "active" : "pending"}`}>{client.website_url ? "Connected" : "Not set"}</span>
        <p className="fine">
          {client.website_url
            ? <>Crawled weekly{crawl ? `; last crawl ${new Date(crawl.finished_at).toLocaleDateString("en-US", { timeZone: client.business_timezone })}` : ""}. <Link href={`/c/${slug}/website`}>Open website inventory</Link></>
            : <>Add it on the <Link href={`/c/${slug}/website`}>Website</Link> page.</>}
        </p>
      </div>

      <div className={`level ${gOn("search_console") || gOn("ga4") ? "on" : ""}`}>
        <b>Level 2 · Google Search Console + Analytics</b>{" "}
        <span className={`pill ${gOn("search_console") ? "active" : "pending"}`}>Search Console {gOn("search_console") ? "on" : "off"}</span>{" "}
        <span className={`pill ${gOn("ga4") ? "active" : "pending"}`}>Analytics {gOn("ga4") ? "on" : "off"}</span>
        <p className="fine">Real search and traffic numbers, read-only. <Link href={`/c/${slug}/seo`}>Connect on SEO / search</Link></p>
      </div>

      <Base44Card slug={slug} staff={staff} conn={(base44 ?? null) as Base44Conn | null} open={openFixes ?? 0} msg={base44Msg} />
    </section>
  );
  const accounts = (
    <>
      <AccountCards title="Paid media" cards={PAID_MEDIA} note="Google Ads and Meta connect on the Paid media page. These are also shown there." />
      <CallRailCard slug={slug} staff={staff} conn={(callrail ?? null) as CallRailConn | null}
                    report={(lastCallRun?.cursor_after ?? null) as CallRailReport | null} stored={callCount ?? 0}
                    tz={client.business_timezone} msg={callrailMsg} />
      <AccountCards title="Local and links" cards={OTHER} note="Google Business Profile connects on the SEO / search page." />
      <CrmCard slug={slug} staff={staff} conn={(crm ?? null) as CrmConn | null}
               report={(lastRun?.cursor_after ?? null) as CrmReport | null} groups={groupCount ?? 0} msg={crmMsg} tz={client.business_timezone} />
    </>
  );

  if (!staff) {
    return (
      <>
        <h1>Integrations</h1>
        <p className="sub">{client.name}</p>
        {levels}
        {accounts}
      </>
    );
  }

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
      <p className="sub">{client.name}</p>
      {levels}
      {accounts}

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
                  <td>{whenIn(c.last_synced_at, client.business_timezone)}</td><td>{c.last_error ?? "—"}</td>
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
                  <td>{whenIn(r.started_at, client.business_timezone)}</td><td>{r.error ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
