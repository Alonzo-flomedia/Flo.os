"use server";
import { redirect } from "next/navigation";
import { canOperate, getClientContext, requireUser } from "@/lib/access";

async function staff(form: FormData) {
  const slug = String(form.get("slug"));
  const { client, role } = await getClientContext(slug);   // 404s for other tenants
  if (!canOperate(role)) redirect(`/c/${slug}?note=denied#notes`);
  const { supabase, user } = await requireUser();
  return { slug, client, supabase, userId: user.id };
}

export async function addNote(form: FormData) {
  const { slug, client, supabase } = await staff(form);
  const title = String(form.get("title") ?? "").trim().slice(0, 200);
  const details = String(form.get("details") ?? "").trim().slice(0, 4000);
  if (!title) redirect(`/c/${slug}?note=empty#notes`);
  const { error } = await supabase.from("client_notes").insert({ client_id: client.id, title, details });
  redirect(`/c/${slug}?note=${error ? "failed" : "added"}#notes`);
}

export async function setNoteDone(form: FormData) {
  const { slug, client, supabase, userId } = await staff(form);
  const done = form.get("done") === "1";
  const { error } = await supabase.from("client_notes")
    .update(done ? { status: "done", done_by: userId, done_at: new Date().toISOString() }
                 : { status: "open", done_by: null, done_at: null })
    .eq("id", Number(form.get("id"))).eq("client_id", client.id);
  redirect(`/c/${slug}?note=${error ? "failed" : done ? "done" : "reopened"}#notes`);
}
