import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("booking caller security boundaries", () => {
  it("keeps public browser writes behind the rate-limited HTTP route", () => {
    const wizard = read("src/components/booking-wizard/BookingWizardSteps.tsx");
    const page = read("src/routes/agendar.$shopSlug.tsx");
    expect(wizard).not.toMatch(/\.rpc\("upsert_public_booking_client"/);
    expect(wizard).not.toMatch(/\.rpc\("book_appointment_safe"/);
    expect(wizard).toMatch(/"Idempotency-Key": bookingAttempt\.current\.key/);
    expect(wizard).toMatch(/keyForBookingAttempt\(bookingAttempt\.current, payload/);
    expect(page).not.toMatch(/idempotencyKey={bookingIdempotencyKeyRef\.current}/);
  });

  it("keeps public availability inside the Barber catalog and uses server duration", () => {
    const availability = read("src/lib/availability.functions.ts");
    // o catálogo aceito vem da vertical atual (Brizu = motor 'barbearia')
    expect(availability).toContain("!belongsToVertical(CURRENT_VERTICAL, businessType)");
    expect(availability).toMatch(/dz23_shop_ready_for_booking/);
    expect(availability).toMatch(/list_public_booking_professionals/);
    expect(availability).toMatch(/durationMinutes: service\?\.duration_minutes/);
    expect(availability).not.toMatch(/durationMinutes: data\.durationMinutes/);
  });

  it("uses the customer contract and service-role staff contract in Sofia", () => {
    const sofia = read("src/routes/api/sofia/chat.ts");
    expect(sofia).not.toMatch(/supabase\.rpc\("book_appointment_safe"/);
    expect(sofia).toMatch(/supabase\.rpc\([\s\S]{0,80}"book_appointment_customer"/);
    expect(sofia).toMatch(/supabaseAdmin\.rpc\([\s\S]{0,80}"book_appointment_admin"/);
    expect(sofia).toMatch(/customer:\s*\[[\s\S]{0,200}"book_appointment"/);
  });

  it("creates recurring staff bookings only after membership validation", () => {
    const recurring = read("src/lib/agenda-v2.functions.ts");
    const memberCheck = recurring.indexOf('context.supabase.rpc("is_shop_member"');
    const booking = recurring.indexOf('supabaseAdmin.rpc("book_appointment_admin"');
    expect(memberCheck).toBeGreaterThan(-1);
    expect(booking).toBeGreaterThan(memberCheck);
    expect(recurring).not.toMatch(/\.rpc\("book_appointment_safe"/);
  });

  it("does not regrant deprecated public booking RPCs during ACL reconciliation", () => {
    const acl = read("scripts/cutover/reconciliar-acl-funcoes.sql");
    for (const fn of [
      "upsert_public_booking_client",
      "book_appointment_safe",
      "book_appointment_any_professional",
    ]) {
      expect(acl).not.toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION ${fn}\\([^;]+ TO`));
    }
  });
});
