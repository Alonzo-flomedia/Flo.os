import { redirect } from "next/navigation";
import { listClients } from "@/lib/access";

export default async function Home() {
  const clients = await listClients();
  if (clients.length > 0) redirect(`/c/${clients[0].slug}`);
  return (
    <main className="login">
      <h1>No clients assigned</h1>
      <p className="sub">Your account has no client access yet. Ask a Flo Media admin to add you.</p>
      <form action="/auth/signout" method="post"><button className="link">Sign out</button></form>
    </main>
  );
}
