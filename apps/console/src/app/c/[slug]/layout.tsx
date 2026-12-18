import Link from "next/link";
import { MODULES } from "@flo-os/contracts";
import { ClientSwitcher } from "@/components/ClientSwitcher";
import { getClientContext, listClients } from "@/lib/access";
import { WhyPrompt } from "@/components/why/WhyPrompt";

const ROLE_LABEL = { flo_admin: "Flo Media admin", operator: "Operator", client_owner: "Client owner" } as const;

export default async function ClientLayout({ children, params }: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [{ client, role }, clients] = await Promise.all([getClientContext(slug), listClients()]);

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">FLO.OS</div>
        {clients.length > 1
          ? <ClientSwitcher clients={clients} current={client.slug} />
          : <div style={{ fontWeight: 700, fontSize: 16 }}>{client.name}</div>}
        {role === "flo_admin" && <Link href="/new-client" className="fine">+ New client</Link>}
        {role === "flo_admin" && <Link href="/memory" className="fine">FLO memory (admins only)</Link>}
        <nav className="nav">
          {MODULES.map((m) => {
            const href = m.key === "overview" ? `/c/${slug}` : `/c/${slug}/${m.key}`;
            return m.released
              ? <Link key={m.key} href={href}>{m.label}</Link>
              : <Link key={m.key} href={href} className="off">{m.label}<small>not released</small></Link>;
          })}
        </nav>
        <div style={{ marginTop: "auto" }} className="sub">
          {ROLE_LABEL[role]}
          <form action="/auth/signout" method="post"><button className="link">Sign out</button></form>
        </div>
      </aside>
      <main>{children}</main>
      {role === "flo_admin" && <WhyPrompt />}
    </div>
  );
}
