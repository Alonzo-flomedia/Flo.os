"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/access";

// Saves the person's reason for an automatically logged change. Admin-only via RLS.
export async function answerWhy(id: string, why: string) {
  const { supabase } = await requireUser();
  const text = why.trim().slice(0, 8000);
  await supabase.from("flo_memory").update(
    text ? { details: text, why_pending: false } : { why_pending: false },
  ).eq("id", id).eq("why_pending", true);
  revalidatePath("/", "layout");
}
