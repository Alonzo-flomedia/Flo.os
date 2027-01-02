import { after, NextResponse, type NextRequest } from "next/server";
import { cronAuthorized } from "@/lib/cron";
import { runStep } from "@/lib/page-run";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Runs one step of a page draft after answering. Called by FLO.OS itself, never on a schedule.
export async function POST(req: NextRequest) {
  if (!cronAuthorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  const { draft } = (await req.json().catch(() => ({}))) as { draft?: number };
  if (!Number.isSafeInteger(draft)) return new NextResponse("Bad request", { status: 400 });
  after(() => runStep(draft!));
  return NextResponse.json({ started: true }, { status: 202 });
}
