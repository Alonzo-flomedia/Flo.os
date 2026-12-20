// FLO.OS shows and counts time in Pacific time. The server itself runs in UTC,
// so never format a date without a timeZone. A client page uses the client's
// business_timezone (Pacific unless changed in Settings); everything else uses FLO_TZ.
export const FLO_TZ = "America/Los_Angeles";

/** "12/20/2026, 1:27:09 PM PST" in the given zone; `empty` when there's no time. */
export const whenIn = (iso: string | null | undefined, tz: string = FLO_TZ, empty = "Never") =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: tz, timeZoneName: "short" }) : empty;

/** The calendar day (YYYY-MM-DD) it is in the given zone at that moment. */
export const dayIn = (d: Date = new Date(), tz: string = FLO_TZ) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** Calendar arithmetic on a YYYY-MM-DD day (no daylight-saving surprises). */
export const shiftDay = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** The UTC instant of noon on a YYYY-MM-DD day in the given zone. */
export function noonIn(day: string, tz: string = FLO_TZ): Date {
  const guess = new Date(`${day}T12:00:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23",
  }).formatToParts(guess).map((x) => [x.type, Number(x.value)]));
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return new Date(guess.getTime() - (shown - guess.getTime()));
}
