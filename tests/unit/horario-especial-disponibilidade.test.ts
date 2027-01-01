/**
 * Os dias especiais gravados no banco são CARREGADOS pela disponibilidade (item 1.701): sem esta leitura, a
 * regra pura existiria e a grade continuaria oferecendo o horário da semana.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeShopAvailability } from "@/lib/availability.server";
import { makeSupabaseMock, type TableFixtures } from "../setup/supabase-mock";

let tabelas: TableFixtures = {};
let opcoes: Parameters<typeof makeSupabaseMock>[1];
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return makeSupabaseMock(tabelas, opcoes);
  },
}));

// segunda-feira; o domingo seguinte é fechado na semana
const VESPERA = "2026-07-06";
const DOMINGO = "2026-07-12";
const especial = (dia: string, abre: string, fecha: string) => ({
  shop_id: "s1",
  dia,
  abre: `${abre}:00`,
  fecha: `${fecha}:00`,
  pausa_inicio: null,
  pausa_fim: null,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-01T00:00:00-03:00"));
  opcoes = undefined;
  tabelas = {
    shops: [{ id: "s1", timezone: "America/Sao_Paulo" }],
    business_hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      shop_id: "s1",
      weekday,
      opens_at: "09:00:00",
      closes_at: "18:00:00",
      break_start: null,
      break_end: null,
      closed: weekday === 0,
    })),
    professionals: [{ id: "ana", name: "Ana", shop_id: "s1", active: true }],
    brizu_horarios_especiais: [],
    professional_regular_schedule: [],
    appointments: [],
    barber_schedule_blocks: [],
    appointment_holds: [],
    calendar_busy_blocks: [],
  };
});
afterEach(() => {
  vi.useRealTimers();
});

const horas = async (dateISO: string) =>
  (await computeShopAvailability({ shopId: "s1", dateISO, durationMinutes: 60 })).slots.map(
    (s) => s.label,
  );

describe("disponibilidade com horário especial gravado", () => {
  it("a data especial encurta o dia; as outras seguem a semana", async () => {
    tabelas.brizu_horarios_especiais = [especial(VESPERA, "09:00", "12:00")];
    expect((await horas(VESPERA)).at(-1)).toBe("11:00");
    expect((await horas("2026-07-07")).at(-1)).toBe("17:00");
  });

  it("abre um domingo fechado na semana", async () => {
    tabelas.brizu_horarios_especiais = [especial(DOMINGO, "10:00", "12:00")];
    expect(await horas(DOMINGO)).toEqual(["10:00", "11:00"]);
  });

  it("o especial de outro estabelecimento não vale aqui", async () => {
    tabelas.brizu_horarios_especiais = [{ ...especial(VESPERA, "09:00", "12:00"), shop_id: "s2" }];
    expect((await horas(VESPERA)).at(-1)).toBe("17:00");
  });

  it("falha ao ler o horário especial é falha, nunca 'sem horário especial'", async () => {
    opcoes = { erros: { "brizu_horarios_especiais.select": { message: "fora do ar" } } };
    expect(await computeShopAvailability({ shopId: "s1", dateISO: VESPERA })).toEqual({
      slots: [],
      notes: ["availability_dependency_error"],
    });
  });
});
