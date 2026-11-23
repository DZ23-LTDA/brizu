import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { funcao } from "../support/schema-brizu";

const availability = readFileSync("src/lib/availability.server.ts", "utf8");
const publicAvailability = readFileSync("src/lib/availability.functions.ts", "utf8");
const publicBooking = readFileSync("src/routes/api/public/booking.ts", "utf8");
const wizard = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");
// Antes: texto da migração legada 20260921020000_booking_readiness_schedule_alignment.
// Agora: o corpo final da função shop_ready_for_bookings no banco do Brizu.
const migration = funcao("public.shop_ready_for_bookings").toLowerCase();

describe("Barber public availability contract", () => {
  it("uses only the canonical persisted Barber business type", () => {
    expect(publicAvailability).toContain('const BARBER_BUSINESS_TYPE = "barbearia"');
    expect(publicBooking).toContain('const BARBER_BUSINESS_TYPE = "barbearia"');
    expect(publicAvailability).not.toContain('"barbershop"');
    expect(publicBooking).not.toContain('"barbershop"');
  });

  it("filters the public wizard at the first tenant lookup", () => {
    expect(wizard).toContain('.eq("business_type", "barbearia")');
    expect(wizard).toContain("readinessError");
    expect(wizard).toContain("servicesError");
  });

  it("fails closed and models every mutation-side busy source", () => {
    expect(availability).toContain('notes: ["availability_dependency_error"]');
    expect(availability).toContain('.from("appointment_holds")');
    expect(availability).toContain('.from("calendar_busy_blocks")');
    expect(availability).not.toContain("DEFAULT_HOURS");
    expect(availability).not.toContain("default_hours_applied");
  });

  it("aligns readiness with the normalized schedule table", () => {
    expect(migration).toContain("from public.business_hours bh");
    expect(migration).not.toContain("professional_regular_schedule");
    expect(migration).not.toContain("s.business_hours");
  });
});
