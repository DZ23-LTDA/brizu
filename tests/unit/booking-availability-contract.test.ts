import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CURRENT_VERTICAL, verticalConferida } from "@/lib/marketplace/current-vertical";
import { belongsToVertical, VERTICALS, type VerticalDef } from "@/lib/marketplace/verticals";
import { funcao } from "../support/schema-brizu";

const sitemap = readFileSync("src/routes/api/public/sitemap.xml.ts", "utf8");
// as duas etapas do motor: ler e resolver
const availability = ["src/lib/availability.server.ts", "src/lib/agenda/motor/resolver-dia.ts"]
  .map((arquivo) => readFileSync(arquivo, "utf8"))
  .join("\n");
const publicAvailability = readFileSync("src/lib/availability.functions.ts", "utf8");
const publicBooking = readFileSync("src/routes/api/public/booking.ts", "utf8");
const wizard = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");
// Antes: texto da migração legada 20260921020000_booking_readiness_schedule_alignment.
// Agora: o corpo final da função shop_ready_for_bookings no banco do Brizu.
const migration = funcao("public.shop_ready_for_bookings").toLowerCase();

describe("Barber public availability contract", () => {
  it("uses only the canonical persisted Barber business type", () => {
    // o tipo aceito vem da vertical atual (Brizu = motor 'barbearia'), não de
    // um literal repetido em cada arquivo
    expect([...CURRENT_VERTICAL.businessTypes]).toEqual(["barbearia"]);
    expect(publicAvailability).toContain("!belongsToVertical(CURRENT_VERTICAL, businessType)");
    expect(publicBooking).toContain("!belongsToVertical(CURRENT_VERTICAL, businessType)");
    for (const fonte of [publicAvailability, publicBooking, wizard, sitemap]) {
      expect(fonte).not.toContain('"barbershop"');
      expect(fonte).not.toMatch(/business_type["']?\s*,\s*["']barbearia["']/);
      expect(fonte).not.toContain("BARBER_BUSINESS_TYPE");
    }
  });

  it("keeps the vertical gate fail-closed", () => {
    // loja inexistente chega como undefined (maybeSingle → null); o portão tem de recusar
    for (const tipo of [undefined, null, "", " barbearia", "BARBEARIA", "salao"]) {
      expect(belongsToVertical(CURRENT_VERTICAL, tipo)).toBe(false);
    }
    expect(belongsToVertical(CURRENT_VERTICAL, "barbearia")).toBe(true);
    // lista vazia não vira curinga
    expect(belongsToVertical({ ...CURRENT_VERTICAL, businessTypes: [] }, "barbearia")).toBe(false);
    // os portões comparam com trim().toLowerCase(); o .in() do banco compara exato.
    // Os dois só batem se os tipos da vertical já estiverem na forma canônica.
    for (const tipo of CURRENT_VERTICAL.businessTypes) {
      expect(tipo).toBe(tipo.trim().toLowerCase());
    }
  });

  it("refuses a misconfigured vertical at load time", () => {
    // todas as verticais declaradas passam pela conferência
    for (const vertical of Object.values(VERTICALS)) {
      expect(verticalConferida(vertical)).toBe(vertical);
    }
    const errada = (businessTypes: string[]) =>
      ({ ...CURRENT_VERTICAL, businessTypes }) as unknown as VerticalDef;
    expect(() => verticalConferida(errada([]))).toThrow(/sem tipos de negócio/);
    for (const tipo of ["Barbearia", " barbearia", "barbearia "]) {
      expect(() => verticalConferida(errada([tipo]))).toThrow(/forma canônica/);
    }
    for (const tipo of ["", "academia", "barber"]) {
      expect(() => verticalConferida(errada([tipo]))).toThrow(/não é um tipo de negócio/);
    }
    // um tipo ruim no meio de uma lista boa também derruba
    expect(() => verticalConferida(errada(["barbearia", "academia"]))).toThrow();
  });

  it("filters the sitemap by the current vertical", () => {
    expect(sitemap).toContain('.in("business_type", [...CURRENT_VERTICAL.businessTypes])');
  });

  it("filters the public wizard at the first tenant lookup", () => {
    expect(wizard).toContain('.in("business_type", [...CURRENT_VERTICAL.businessTypes])');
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
