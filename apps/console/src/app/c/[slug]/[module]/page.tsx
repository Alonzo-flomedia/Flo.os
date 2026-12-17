import { notFound } from "next/navigation";
import { MODULES } from "@flo-os/contracts";
import { getClientContext } from "@/lib/access";

export default async function UnreleasedModule({ params }: {
  params: Promise<{ slug: string; module: string }>;
}) {
  const { slug, module } = await params;
  const mod = MODULES.find((m) => m.key === module && !m.released);
  if (!mod) notFound();
  await getClientContext(slug); // tenant check even for placeholder screens

  return (
    <>
      <h1>{mod.label}</h1>
      <p className="sub">Not released yet</p>
      <section className="card">
        <p className="empty">
          This module isn't part of the current release. It will appear here once its data source,
          reconciliation and release gate are complete. No placeholder metrics are shown.
        </p>
      </section>
    </>
  );
}
