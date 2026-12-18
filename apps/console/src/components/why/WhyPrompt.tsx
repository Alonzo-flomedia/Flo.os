import { requireUser } from "@/lib/access";
import { WhyPopup } from "./WhyPopup";

// Server part: finds the newest change of mine still waiting for a reason. Only admins can read memory.
export async function WhyPrompt() {
  const { supabase, user } = await requireUser();
  const { data, count } = await supabase.from("flo_memory")
    .select("id, title, clients(name)", { count: "exact" })
    .eq("why_pending", true).eq("created_by", user.id)
    .order("created_at", { ascending: false }).limit(1);
  const row = data?.[0] as { id: string; title: string; clients: { name: string } | null } | undefined;
  if (!row) return null;
  return <WhyPopup item={{ id: row.id, title: row.title, client: row.clients?.name ?? "General" }} more={(count ?? 1) - 1} />;
}
