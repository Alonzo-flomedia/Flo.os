import "server-only";
import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

/** Vercel Cron calls the scheduled routes with `Authorization: Bearer $CRON_SECRET`. */
export function cronAuthorized(req: NextRequest) {
  const want = Buffer.from(`Bearer ${process.env.CRON_SECRET ?? ""}`);
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  return (process.env.CRON_SECRET ?? "").length >= 32 && want.length === got.length && timingSafeEqual(want, got);
}
