/** Calendar civil dates must be resolved in Google's IANA zone, never host TZ. */
export function calendarTimeZone(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 128)
    throw new Error("calendar_timezone_missing");
  return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
}

function localParts(instant: number, zone: string): string {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(instant))
      .map((part) => [part.type, part.value]),
  );
  return `${values.year.padStart(4, "0")}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}`;
}

function civilInstant(civil: string, zone: string, allDay: boolean): string {
  const utc = Date.parse(civil + "Z");
  const whole = civil.slice(0, 19);
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 19) !== whole)
    throw new Error("calendar_civil_invalid");
  // Sample both sides of any nearby DST transition, then verify candidates.
  const offsets = new Set<number>();
  for (let hour = -36; hour <= 36; hour += 6) {
    const sample = utc + hour * 3600000;
    offsets.add(Date.parse(localParts(sample, zone) + "Z") - Math.floor(sample / 1000) * 1000);
  }
  const candidates = [...offsets].map((offset) => utc - offset).sort((a, b) => a - b);
  const exact = candidates.filter((candidate) => localParts(candidate, zone) === whole);
  if (exact.length === 1 || (allDay && exact.length > 1)) return new Date(exact[0]).toISOString();
  if (allDay) {
    // A midnight DST gap starts the civil day at its first valid instant.
    const after = candidates
      .filter((candidate) => {
        const local = localParts(candidate, zone);
        return local.slice(0, 10) === civil.slice(0, 10) && local > whole;
      })
      .sort((a, b) => localParts(a, zone).localeCompare(localParts(b, zone)));
    if (after.length) return new Date(after[0]).toISOString();
  }
  // Ambiguous/nonexistent wall-clock dateTime needs an explicit offset.
  throw new Error("calendar_civil_ambiguous_or_missing");
}

export function calendarInstant(point: unknown, collectionZone: string): string {
  if (!point || typeof point !== "object") throw new Error("calendar_interval_missing");
  const value = point as { date?: unknown; dateTime?: unknown; timeZone?: unknown };
  const zone = value.timeZone === undefined ? collectionZone : calendarTimeZone(value.timeZone);
  if (value.date !== undefined && value.dateTime !== undefined)
    throw new Error("calendar_interval_mixed");
  if (typeof value.date === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value.date))
    return civilInstant(value.date + "T00:00:00", zone, true);
  if (typeof value.dateTime !== "string") throw new Error("calendar_interval_missing");
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?)(Z|[+-]\d{2}:\d{2})?$/u.exec(
    value.dateTime,
  );
  if (!match) throw new Error("calendar_datetime_invalid");
  if (!match[2]) return civilInstant(match[1], zone, false);
  const utcCivil = Date.parse(match[1] + "Z");
  const instant = Date.parse(value.dateTime);
  if (
    !Number.isFinite(instant) ||
    !Number.isFinite(utcCivil) ||
    new Date(utcCivil).toISOString().slice(0, 19) !== match[1].slice(0, 19)
  )
    throw new Error("calendar_datetime_invalid");
  return new Date(instant).toISOString();
}
