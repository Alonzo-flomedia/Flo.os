import { getClientContext } from "@/lib/access";
import { AccountCards, PAID_MEDIA } from "@/components/AccountCards";

export default async function PaidMedia({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { client } = await getClientContext(slug);
  return (
    <>
      <h1>Paid media</h1>
      <p className="sub">{client.name} · ad spend and results appear here once the ad accounts are connected. No sample numbers are shown.</p>
      <AccountCards title="Ad accounts" cards={PAID_MEDIA} note="Read-only: FLO.OS will read spend and results, and never change a campaign without approval." />
    </>
  );
}
