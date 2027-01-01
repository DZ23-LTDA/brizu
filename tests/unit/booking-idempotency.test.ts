import { describe, expect, it } from "vitest";
import { keyForBookingAttempt } from "@/lib/booking-idempotency";

describe("public booking attempt idempotency", () => {
  it("keeps one key for a retry of the same request", () => {
    let generated = 0;
    const newKey = () => `key-${++generated}`;
    const request = {
      service_id: "service-a",
      starts_at: "2030-01-01T12:00:00Z",
      guest: { name: "QA" },
    };
    const first = keyForBookingAttempt(null, request, newKey);
    const retry = keyForBookingAttempt(first, { ...request }, newKey);
    expect(retry).toBe(first);
    expect(generated).toBe(1);
  });

  it("rotates the key when the slot, service, or guest changes", () => {
    let generated = 0;
    const newKey = () => `key-${++generated}`;
    const initial = {
      service_id: "service-a",
      starts_at: "2030-01-01T12:00:00Z",
      guest: { name: "QA" },
    };
    const first = keyForBookingAttempt(null, initial, newKey);
    const newSlot = keyForBookingAttempt(
      first,
      { ...initial, starts_at: "2030-01-01T13:00:00Z" },
      newKey,
    );
    const newService = keyForBookingAttempt(
      newSlot,
      { ...initial, service_id: "service-b" },
      newKey,
    );
    const newGuest = keyForBookingAttempt(
      newService,
      { ...initial, guest: { name: "Outro QA" } },
      newKey,
    );
    expect([first.key, newSlot.key, newService.key, newGuest.key]).toEqual([
      "key-1",
      "key-2",
      "key-3",
      "key-4",
    ]);
  });
});
