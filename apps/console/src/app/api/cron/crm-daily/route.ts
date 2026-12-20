import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { crmTargets, syncCrm } from "@/lib/crm-sync";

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
  const targets = await crmTargets();
  let ok = 0, failed = 0;
  for (const t of targets) {            // one client at a time: gentle on the CRM's API
    try { await syncCrm(t); ok++; } catch { failed++; }
  }
  return NextResponse.json({ connections: targets.length, ok, failed });
}
