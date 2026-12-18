import { canOperate, getClientContext, requireUser } from "@/lib/access";
import { InviteForm, SettingsForm } from "./forms";
import { removeMember, revokeInvite } from "./actions";

export const dynamic = "force-dynamic";

const ROLE = { operator: "Operator", client_owner: "Client owner" } as const;
const money = (n: number | null) =>
  n == null ? "Not set" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

export default async function Settings({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { client, role } = await getClientContext(slug);

  if (!canOperate(role)) {
    return (
      <>
        <h1>Settings</h1>
        <p className="sub">{client.name} · managed by Flo Media. Ask your Flo Media contact to change anything here.</p>
        <section className="card">
          <dl className="facts">
            <dt>Time zone</dt><dd>{client.business_timezone}</dd>
            <dt>Trades</dt><dd>{client.trades.join(", ") || "Not set"}</dd>
            <dt>Service ZIPs</dt><dd>{client.service_zips.join(", ") || "Not set"}</dd>
            <dt>Monthly budget cap</dt><dd>{money(client.monthly_budget_cap)}</dd>
          </dl>
        </section>
      </>
    );
  }

  const { supabase } = await requireUser();
  const [team, invites] = await Promise.all([
    supabase.rpc("client_team", { p_client: client.id }),
    supabase.from("client_invitations").select("id, email, role, created_at")
      .eq("client_id", client.id).is("accepted_at", null).order("created_at"),
  ]);
  type Member = { membership_id: string; email: string; role: keyof typeof ROLE };
  const members = (team.data ?? []) as Member[];
  const open = (invites.data ?? []) as { id: string; email: string; role: keyof typeof ROLE }[];
  const isAdmin = role === "flo_admin";

  return (
    <>
      <h1>Settings &amp; team</h1>
      <p className="sub">{client.name}</p>

      <section className="card">
        <h3>Client profile</h3>
        <SettingsForm client={client} slug={slug} />
      </section>

      <section className="card">
        <h3>Team</h3>
        <p className="fine">People who can log in and see {client.name}. Flo Media admins see every client and aren't listed.</p>
        {members.length === 0 ? <p className="empty">Nobody yet.</p> : (
          <table>
            <thead><tr><th>Email</th><th>Role</th><th></th></tr></thead>
            <tbody>{members.map((m) => (
              <tr key={m.membership_id}>
                <td>{m.email}</td><td>{ROLE[m.role]}</td>
                <td style={{ textAlign: "right" }}>{isAdmin && (
                  <form action={removeMember}>
                    <input type="hidden" name="membership" value={m.membership_id} />
                    <input type="hidden" name="slug" value={slug} />
                    <button className="link">Remove</button>
                  </form>
                )}</td>
              </tr>
            ))}</tbody>
          </table>
        )}

        <h4 className="label">Invite someone</h4>
        <InviteForm clientId={client.id} slug={slug} canInviteOperators={isAdmin} />

        {open.length > 0 && (
          <>
            <h4 className="label">Waiting to sign in</h4>
            <table>
              <tbody>{open.map((i) => (
                <tr key={i.id}>
                  <td>{i.email}</td><td>{ROLE[i.role]}</td>
                  <td style={{ textAlign: "right" }}>
                    <form action={revokeInvite}>
                      <input type="hidden" name="invitation" value={i.id} />
                      <input type="hidden" name="slug" value={slug} />
                      <button className="link">Cancel invite</button>
                    </form>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </>
        )}
      </section>
    </>
  );
}
