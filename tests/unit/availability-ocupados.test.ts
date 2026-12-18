/**
 * F27-6 fatia 4: horários tomados vêm no mesmo pedido, só a hora, para a tela
 * riscar. Nunca quem ocupou nem por quê.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type TableFixtures } from "../setup/supabase-mock";

let fixtures: TableFixtures = {};
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return makeSupabaseMock({
      shops: [{ id: "s1", timezone: "America/Sao_Paulo" }],
      ...fixtures,
    });
  },
}));

// sábado 2026-07-04, das 09:00 às 12:00, intervalo 10:00-10:30
const DATE = "2026-07-04";
const iso = (hhmm: string) => new Date(`${DATE}T${hhmm}:00-03:00`).toISOString();
const base = (): TableFixtures => ({
  business_hours: [
    {
      weekday: 6,
      opens_at: "09:00",
      closes_at: "12:00",
      break_start: "10:00",
      break_end: "10:30",
      closed: false,
      shop_id: "s1",
    },
  ],
  professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
  appointments: [
    {
      professional_id: "p1",
      shop_id: "s1",
      starts_at: iso("09:00"),
      ends_at: iso("09:30"),
      status: "confirmed",
      client_name: "Fulano Sigiloso",
    },
  ],
  barber_schedule_blocks: [
    {
      professional_id: "p1",
      shop_id: "s1",
      starts_at: iso("11:00"),
      ends_at: iso("11:30"),
      reason: "consulta médica",
    },
  ],
});
const calcular = async (incluirOcupados: boolean) => {
  const { computeShopAvailability } = await import("@/lib/availability.server");
  return computeShopAvailability({
    shopId: "s1",
    dateISO: DATE,
    durationMinutes: 30,
    incluirOcupados,
  });
};

beforeEach(() => {
  fixtures = base();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-01T00:00:00-03:00"));
});
afterEach(() => vi.useRealTimers());

describe("horários tomados na disponibilidade", () => {
  it("lista o marcado e o bloqueado, nunca o intervalo nem o livre", async () => {
    const out = await calcular(true);
    expect(out.ocupados!.map((o) => o.label)).toEqual(["09:00", "11:00"]);
    expect(out.slots.map((s) => s.label)).not.toContain("09:00");
    expect(out.slots.map((s) => s.label)).not.toContain("11:00");
  });

  it("devolve só hora, instante e profissional: nada de cliente nem motivo", async () => {
    const out = await calcular(true);
    for (const o of out.ocupados!) {
      expect(Object.keys(o).sort()).toEqual(["label", "professional_id", "starts_at"]);
    }
    expect(JSON.stringify(out)).not.toMatch(/Fulano|consulta médica/);
  });

  it("um horário tomado nunca cruza um horário livre oferecido", async () => {
    const out = await calcular(true);
    const livres = out.slots.map((s) => [Date.parse(s.starts_at), Date.parse(s.ends_at)]);
    for (const o of out.ocupados!) {
      const t = Date.parse(o.starts_at);
      expect(livres.some(([i, f]) => t < f && t + 30 * 60_000 > i)).toBe(false);
    }
  });

  it("marcação curta: a grade cruzaria um livre, então não risca nada ali", async () => {
    fixtures.appointments = [
      {
        professional_id: "p1",
        shop_id: "s1",
        starts_at: iso("09:00"),
        ends_at: iso("09:15"),
        status: "confirmed",
      },
    ];
    fixtures.barber_schedule_blocks = [];
    const out = await calcular(true);
    // o livre das 09:15 ocupa parte da faixa 09:00-09:30: nada a riscar
    expect(out.slots.map((s) => s.label)).toContain("09:15");
    expect(out.ocupados).toEqual([]);
  });

  it("marcação dentro do intervalo não vira horário ocupado", async () => {
    fixtures.appointments = [
      {
        professional_id: "p1",
        shop_id: "s1",
        starts_at: iso("10:00"),
        ends_at: iso("10:30"),
        status: "confirmed",
      },
    ];
    fixtures.barber_schedule_blocks = [];
    const out = await calcular(true);
    expect(out.ocupados).toEqual([]);
  });

  it("horário que já passou não aparece como ocupado", async () => {
    vi.setSystemTime(new Date(`${DATE}T10:45:00-03:00`));
    const out = await calcular(true);
    expect(out.ocupados!.map((o) => o.label)).toEqual(["11:00"]);
  });

  it("dia longo com serviço curto não perde a tarde pelo teto", async () => {
    fixtures.business_hours = [
      {
        weekday: 6,
        opens_at: "08:00",
        closes_at: "20:00",
        break_start: null,
        break_end: null,
        closed: false,
        shop_id: "s1",
      },
    ];
    fixtures.appointments = [
      {
        professional_id: "p1",
        shop_id: "s1",
        starts_at: iso("08:00"),
        ends_at: iso("20:00"),
        status: "confirmed",
      },
    ];
    fixtures.barber_schedule_blocks = [];
    const { computeShopAvailability } = await import("@/lib/availability.server");
    const out = await computeShopAvailability({
      shopId: "s1",
      dateISO: DATE,
      durationMinutes: 10,
      stepMinutes: 10,
      incluirOcupados: true,
    });
    expect(out.ocupados).toHaveLength(72);
    expect(out.ocupados!.at(-1)!.label).toBe("19:50");
  });

  it("folga o expediente inteiro: não atende, sem grade riscada", async () => {
    fixtures.appointments = [];
    fixtures.barber_schedule_blocks = [
      { professional_id: "p1", shop_id: "s1", starts_at: iso("09:00"), ends_at: iso("10:00") },
      // o intervalo da loja (10:00-10:30) emenda os dois bloqueios
      { professional_id: "p1", shop_id: "s1", starts_at: iso("10:30"), ends_at: iso("12:00") },
    ];
    const out = await calcular(true);
    expect(out.ausentes).toEqual(["p1"]);
    expect(out.ocupados).toEqual([]);
    expect(out.slots).toEqual([]);
  });

  it("dia lotado por clientes não é ausência: segue riscado", async () => {
    fixtures.barber_schedule_blocks = [];
    fixtures.appointments = [
      {
        professional_id: "p1",
        shop_id: "s1",
        starts_at: iso("09:00"),
        ends_at: iso("12:00"),
        status: "confirmed",
      },
    ];
    const out = await calcular(true);
    expect(out.ausentes).toEqual([]);
    expect(out.ocupados!.length).toBeGreaterThan(0);
  });

  it("bloqueio de parte do dia não é ausência", async () => {
    const out = await calcular(true);
    expect(out.ausentes).toEqual([]);
  });

  it("sem pedir (remarcação), a resposta não muda", async () => {
    const out = await calcular(false);
    expect(out).not.toHaveProperty("ocupados");
  });
});
