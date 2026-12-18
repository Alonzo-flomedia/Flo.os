import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { crawlAndStore, websitesDue } from "@/lib/collector";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: NextRequest) {
  const want = Buffer.from(`Bearer ${process.env.CRON_SECRET ?? ""}`);
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  return (process.env.CRON_SECRET ?? "").length >= 32 && want.length === got.length && timingSafeEqual(want, got);
}

// Daily run: re-crawls every site whose last crawl is over 7 days old, as many as fit in ~4 minutes.
export async function GET(req: NextRequest) {
  if (!authorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  const t0 = Date.now();
  const due = await websitesDue();
  const done: { client_id: string; status: string; pages: number }[] = [];
  for (const site of due) {
    const left = 250_000 - (Date.now() - t0);
    if (left < 60_000) break; // the rest go tomorrow
    try {
      const r = await crawlAndStore(site.client_id, site.website_url, "schedule", Math.min(120_000, left - 20_000));
      done.push({ client_id: site.client_id, status: r.status, pages: r.pages.length });
    } catch {
      done.push({ client_id: site.client_id, status: "error", pages: 0 });
    }
  }
  return NextResponse.json({ due: due.length, crawled: done });
}
