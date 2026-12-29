import { NextResponse, type NextRequest } from "next/server";
import { collect, scheduledTargets } from "@/lib/collector";
import { cronAuthorized } from "@/lib/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  const targets = await scheduledTargets();
  let ok = 0, failed = 0;
  for (const t of targets) {            // sequential: gentle on Google quotas
    try { await collect(t); ok++; } catch { failed++; }
  }
  return NextResponse.json({ connections: targets.length, ok, failed });
}
