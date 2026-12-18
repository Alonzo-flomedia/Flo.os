import { redirect } from "next/navigation";
import { listClients, requireUser } from "@/lib/access";

export default async function Home() {
  const clients = await listClients();
  if (clients.length > 0) redirect(`/c/${clients[0].slug}`);

  const { supabase, user } = await requireUser();
  const { data: admin } = await supabase
    .from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle();

  return (
    <main className="login">
      <h1>{admin ? "No clients yet" : "No clients assigned"}</h1>
      <p className="sub">
        {admin
          ? "You're a Flo Media admin. Clients appear here once they're onboarded."
          : "Your account has no client access yet. Ask a Flo Media admin to add you."}
      </p>
      {admin && <p><a className="btn" href="/new-client">+ Add a client</a></p>}
      <form action="/auth/signout" method="post"><button className="link">Sign out</button></form>
    </main>
  );
}
