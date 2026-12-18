import "server-only";
import { cache } from "react";
import { redirect, notFound } from "next/navigation";
import type { Client, EffectiveRole, MembershipRole } from "@flo-os/contracts";
import { createClient } from "./supabase/server";

const CLIENT_COLS =
  "id, slug, name, business_timezone, trades, service_zips, monthly_budget_cap, website_url, is_active";

export const requireUser = cache(async () => {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  return { supabase, user };
});

/** Clients the user may see. RLS does the filtering; no client-side trust. */
export const listClients = cache(async (): Promise<Client[]> => {
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("clients")
    .select(CLIENT_COLS)
    .eq("is_active", true)
    .order("name");
  if (error) throw new Error(`clients query failed: ${error.message}`);
  return (data ?? []) as Client[];
});

/** Resolves a client by slug and the caller's role in it, or 404s.
 * A slug belonging to another tenant is indistinguishable from a missing one. */
export const getClientContext = cache(
  async (slug: string): Promise<{ client: Client; role: EffectiveRole }> => {
    const { supabase, user } = await requireUser();

    const { data: client, error } = await supabase
      .from("clients")
      .select(CLIENT_COLS)
      .eq("slug", slug)
      .maybeSingle();
    if (error) throw new Error(`client lookup failed: ${error.message}`);
    if (!client) notFound();

    const { data: admin } = await supabase
      .from("platform_admins")
      .select("user_id")
      .eq("user_id", user.id)
      .maybeSingle();
    if (admin) return { client: client as Client, role: "flo_admin" };

    const { data: membership } = await supabase
      .from("memberships")
      .select("role")
      .eq("user_id", user.id)
      .eq("client_id", client.id)
      .maybeSingle();
    if (!membership) notFound();

    return { client: client as Client, role: membership.role as MembershipRole };
  },
);

export const canOperate = (role: EffectiveRole) => role === "flo_admin" || role === "operator";
