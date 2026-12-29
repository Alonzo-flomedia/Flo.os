import { NextResponse, type NextRequest } from "next/server";
import { callrailTargets, syncCallRail } from "@/lib/callrail-sync";
import { cronAuthorized } from "@/lib/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  const targets = await callrailTargets();
  let ok = 0, failed = 0;
  for (const t of targets) {            // one client at a time: CallRail allows 1,000 requests an hour
    try { await syncCallRail(t); ok++; } catch { failed++; }
  }
  return NextResponse.json({ connections: targets.length, ok, failed });
}
