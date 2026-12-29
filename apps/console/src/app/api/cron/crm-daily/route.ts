import { NextResponse, type NextRequest } from "next/server";
import { crmTargets, syncCrm } from "@/lib/crm-sync";
import { cronAuthorized } from "@/lib/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  const targets = await crmTargets();
  let ok = 0, failed = 0;
  for (const t of targets) {            // one client at a time: gentle on the CRM's API
    try { await syncCrm(t); ok++; } catch { failed++; }
  }
  return NextResponse.json({ connections: targets.length, ok, failed });
}
