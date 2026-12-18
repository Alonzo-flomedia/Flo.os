"use server";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/access";
import { crawlAndStore } from "@/lib/collector";

export type NewClientState = { error?: string } | undefined;

const slugify = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** Onboarding needs only a name and the website. Everything else is optional, later. */
export async function createClientAction(_: NewClientState, form: FormData): Promise<NewClientState> {
  const { supabase } = await requireUser();
  const name = String(form.get("name") ?? "").trim();
  let website = String(form.get("website_url") ?? "").trim();
  if (!name) return { error: "Enter the business name." };
  if (!website) return { error: "Enter the website address." };
  if (!/^https?:\/\//i.test(website)) website = `https://${website}`;
  const slug = slugify(name);
  if (!slug) return { error: "Use a name with letters or numbers." };

  // RLS: only Flo Media admins may create clients.
  const { data, error } = await supabase.from("clients")
    .insert({ name, slug, website_url: website }).select("id, slug").single();
  if (error) {
    return { error: error.code === "23505" ? "A client with that name already exists."
      : error.code === "23514" ? "Website must look like https://example.com"
      : error.code === "42501" ? "Only Flo Media admins can add clients." : error.message };
  }
  after(() => crawlAndStore(data.id, website, "manual").catch(() => undefined));
  redirect(`/c/${data.slug}/website?msg=started`);
}
