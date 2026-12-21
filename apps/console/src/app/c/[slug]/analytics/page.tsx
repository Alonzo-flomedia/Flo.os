import Link from "next/link";
import { getClientContext, requireUser } from "@/lib/access";
import { loadReportData } from "@/lib/report-data";
import type { ViewType } from "@/lib/reporting";
import { LeadsTab } from "./leads-tab";
import { PeriodView } from "./period-view";
import { WeeklyView } from "./weekly-view";

export const dynamic = "force-dynamic";

const TABS = [
  ["leads", "Leads"], ["weekly", "Weekly"], ["monthly", "Monthly"], ["quarterly", "Quarterly"], ["bi_yearly", "Bi-Yearly"], ["yearly", "Yearly"],
] as const;
type Tab = (typeof TABS)[number][0];

export default async function LeadLedger({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const { client, role } = await getClientContext(slug);
  const tab: Tab = TABS.some(([k]) => k === sp.tab) ? (sp.tab as Tab) : "leads";

  let body: React.ReactNode;
  if (tab === "leads") {
    body = <LeadsTab slug={slug} />;
  } else {
    const { supabase } = await requireUser();
    const data = await loadReportData(supabase, client);
    body = tab === "weekly"
      ? <WeeklyView client={client} data={data} sp={sp} />
      : <PeriodView slug={slug} client={client} role={role} data={data} view={tab as ViewType} sp={sp} />;
  }

  return (
    <>
      <div className="no-print">
        <h1>Lead ledger</h1>
        <p className="sub" style={{ marginBottom: 12 }}>{client.name}</p>
        <nav className="tabs" aria-label="Lead ledger views">
          {TABS.map(([k, label]) => (
            <Link key={k} href={k === "leads" ? `/c/${slug}/analytics` : `/c/${slug}/analytics?tab=${k}`} className={k === tab ? "on" : ""} aria-current={k === tab ? "page" : undefined}>{label}</Link>
          ))}
        </nav>
      </div>
      {sp.msg && <p className="banner no-print">{sp.msg}</p>}
      {body}
    </>
  );
}
