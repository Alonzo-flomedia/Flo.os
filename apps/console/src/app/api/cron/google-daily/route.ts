import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { collect, scheduledTargets } from "@/lib/collector";
import { memoryNightly } from "@/lib/memory-nightly";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Vercel Cron calls this daily with `Authorization: Bearer $CRON_SECRET`.
function authorized(req: NextRequest) {
  const want = Buffer.from(`Bearer ${process.env.CRON_SECRET ?? ""}`);
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  return (process.env.CRON_SECRET ?? "").length >= 32 && want.length === got.length && timingSafeEqual(want, got);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  const targets = await scheduledTargets();
  let ok = 0, failed = 0;
  for (const t of targets) {            // sequential: gentle on Google quotas
    try { await collect(t); ok++; } catch { failed++; }
  }
  // After the day's data is stored: check due expectations and record notable changes.
  let memory: unknown = null;
  try { memory = await memoryNightly(); } catch (e) { memory = { error: (e as Error).message }; }
  return NextResponse.json({ connections: targets.length, ok, failed, memory });
}
