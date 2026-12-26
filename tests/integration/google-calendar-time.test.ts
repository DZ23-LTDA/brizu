import { describe, expect, it } from "vitest";
import { calendarInstant, calendarTimeZone } from "@/lib/google/google-calendar-time.server";

describe("Google Calendar civil time", () => {
  it.each([
    [
      "America/Sao_Paulo",
      "2026-10-01",
      "2026-10-02",
      "2026-10-01T03:00:00.000Z",
      "2026-10-02T03:00:00.000Z",
      24,
    ],
    [
      "America/New_York",
      "2026-03-08",
      "2026-03-09",
      "2026-03-08T05:00:00.000Z",
      "2026-03-09T04:00:00.000Z",
      23,
    ],
    [
      "America/New_York",
      "2026-11-01",
      "2026-11-02",
      "2026-11-01T04:00:00.000Z",
      "2026-11-02T05:00:00.000Z",
      25,
    ],
    [
      "America/Sao_Paulo",
      "2018-11-04",
      "2018-11-05",
      "2018-11-04T03:00:00.000Z",
      "2018-11-05T02:00:00.000Z",
      23,
    ],
    [
      "Asia/Kathmandu",
      "2026-10-01",
      "2026-10-02",
      "2026-09-30T18:15:00.000Z",
      "2026-10-01T18:15:00.000Z",
      24,
    ],
  ])(
    "resolves %s civil %s through exclusive %s",
    (zone, start, end, expectedStart, expectedEnd, hours) => {
      const first = calendarInstant({ date: start }, zone);
      const last = calendarInstant({ date: end }, zone);
      expect(first).toBe(expectedStart);
      expect(last).toBe(expectedEnd);
      expect((Date.parse(last) - Date.parse(first)) / 3_600_000).toBe(hours);
    },
  );
  it("uses event timezone for a civil time and preserves explicit offset instants", () => {
    expect(
      calendarInstant(
        { dateTime: "2026-10-01T09:15:12.125", timeZone: "America/Sao_Paulo" },
        "UTC",
      ),
    ).toBe("2026-10-01T12:15:12.125Z");
    expect(calendarInstant({ dateTime: "2026-10-01T09:15:12-03:00" }, "Asia/Tokyo")).toBe(
      "2026-10-01T12:15:12.000Z",
    );
  });
  it.each(["2026-03-08T02:30:00", "2026-11-01T01:30:00"])(
    "requires an offset for missing/ambiguous civil time %s",
    (dateTime) => {
      expect(() => calendarInstant({ dateTime }, "America/New_York")).toThrow(
        "calendar_civil_ambiguous_or_missing",
      );
    },
  );
  it("accepts both explicit offsets at the repeated DST hour", () => {
    expect(calendarInstant({ dateTime: "2026-11-01T01:30:00-04:00" }, "America/New_York")).toBe(
      "2026-11-01T05:30:00.000Z",
    );
    expect(calendarInstant({ dateTime: "2026-11-01T01:30:00-05:00" }, "America/New_York")).toBe(
      "2026-11-01T06:30:00.000Z",
    );
  });
  it.each([
    { date: "2026-02-30" },
    { dateTime: "2026-02-30T09:00:00Z" },
    { dateTime: "2026-10-01T09:00:00", timeZone: "Invalid/Timezone" },
    { date: "2026-10-01", dateTime: "2026-10-01T00:00:00Z" },
    { dateTime: "2026-10-01" },
    { dateTime: "2026-10-01T25:00:00Z" },
    { date: "2011-12-30", timeZone: "Pacific/Apia" },
  ])("rejects malformed or nonexistent interval %j", (point) => {
    expect(() => calendarInstant(point, "UTC")).toThrow();
  });
  it("requires a valid collection timezone", () => {
    expect(calendarTimeZone("America/Sao_Paulo")).toBe("America/Sao_Paulo");
    for (const zone of [undefined, "", 3, "Invalid/Timezone"])
      expect(() => calendarTimeZone(zone)).toThrow();
  });
});
