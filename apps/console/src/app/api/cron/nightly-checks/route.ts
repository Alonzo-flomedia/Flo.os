import { NextResponse, type NextRequest } from "next/server";
import { schedulerDb, schedulerSecret } from "@/lib/collector";
import { cronAuthorized } from "@/lib/cron";
import { healthEmail, type Health } from "@/lib/health";
import { memoryNightly } from "@/lib/memory-nightly";
import { LATEST_MIGRATION } from "@/lib/schema-version";
import { alertsConfigured, sendAlert } from "@/lib/send-alert";
import { FLO_TZ } from "@/lib/time";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Runs after every sync (see vercel.json): result checks and trends first, then one email if
// something is broken. Answers 500 when a step fails, so Vercel's cron log shows it too.
export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  const message = (e: unknown) => (e instanceof Error ? e.message : "unknown error");

  let memory: unknown = null, jobError: string | null = null;
  try { memory = await memoryNightly(); } catch (e) { jobError = message(e); }

  let email: string;
  try {
    const { data, error } = await schedulerDb().rpc("scheduler_health", { p_secret: schedulerSecret(), p_expected: LATEST_MIGRATION });
    if (error) throw new Error(error.message);
    const url = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : req.nextUrl.origin;
    const mail = healthEmail(data as Health, { tz: FLO_TZ, url, jobError });
    if (!mail) email = "nothing to report";
    else if (!alertsConfigured()) email = "not set up";
    else { await sendAlert(mail); email = "sent"; }
  } catch (e) {
    console.error("nightly health check failed:", message(e));
    email = "failed";
  }
  return NextResponse.json({ memory, jobError, email }, { status: jobError || email === "failed" ? 500 : 200 });
}
