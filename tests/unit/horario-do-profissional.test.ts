/**
 * Horário próprio de cada profissional (migração 20261124003700): a grade e a
 * sequência oferecem o que a reserva aceita.
 *
 * As semanas e os casos são lidos de tests/sql/horario-do-profissional.sql, que
 * os passa pelos caminhos que gravam no banco; aqui eles passam pelo motor.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeShopAvailability } from "@/lib/availability.server";
import { somarDias } from "@/lib/shop-clock";
import { makeSupabaseMock, type TableFixtures } from "../setup/supabase-mock";

let tabelas: TableFixtures = {};
let opcoes: Parameters<typeof makeSupabaseMock>[1];
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return makeSupabaseMock(tabelas, opcoes);
  },
}));

const SQL = readFileSync(resolve(__dirname, "../sql/horario-do-profissional.sql"), "utf8");

function linhasDe(nome: string): string[][] {
  const achado = new RegExp(`-- ${nome}:inicio([\\s\\S]*?)-- ${nome}:fim`).exec(SQL);
  if (!achado) throw new Error(`bloco ${nome} não encontrado no teste SQL`);
  return [...achado[1].replace(/--.*$/gm, "").matchAll(/\(([^)]*)\)/g)].map((m) =>
    m[1].split(",").map((v) => v.trim().replaceAll("'", "")),
  );
}
const hora = (v: string | undefined) => (!v || v === "NULL" ? null : `${v}:00`);
const DIAS = [0, 1, 2, 3, 4, 5, 6];

const SEMANA_DA_LOJA = linhasDe("semana-loja");
const SEMANA_DELE = linhasDe("semana-profissional");
const CASOS = linhasDe("casos-profissional").map(([dow, inicio, cabe]) => ({
  dow: Number(dow),
  inicio,
  cabe: cabe === "true",
}));

const expediente = DIAS.map((weekday) => {
  const linha = SEMANA_DA_LOJA.find(([dow]) => Number(dow) === weekday);
  return {
    shop_id: "s1",
    weekday,
    opens_at: hora(linha?.[1]),
    closes_at: hora(linha?.[2]),
    break_start: hora(linha?.[3]),
    break_end: hora(linha?.[4]),
    closed: !linha,
  };
});
const horarioDe = (professional_id: string) =>
  DIAS.map((weekday) => {
    const linha = SEMANA_DELE.find(([dow]) => Number(dow) === weekday);
    return {
      shop_id: "s1",
      professional_id,
      weekday,
      trabalha: !!linha as boolean | null,
      start_time: hora(linha?.[1]),
      end_time: hora(linha?.[2]),
      pausa_inicio: hora(linha?.[3]),
      pausa_fim: hora(linha?.[4]),
    };
  });

// segunda 2026-07-06 a domingo 2026-07-12
const dataDoDia = (dow: number) => `2026-07-${String(6 + ((dow + 6) % 7)).padStart(2, "0")}`;
const SEGUNDA = dataDoDia(1);
const TERCA = dataDoDia(2);
const FUSOS = [
  ["America/Sao_Paulo", "-03:00"],
  ["America/Manaus", "-04:00"],
] as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-01T00:00:00-03:00"));
  opcoes = undefined;
  tabelas = {
    shops: [{ id: "s1", timezone: "America/Sao_Paulo" }],
    business_hours: expediente,
    professionals: [
      { id: "ana", name: "Ana", shop_id: "s1", active: true },
      { id: "bia", name: "Bia", shop_id: "s1", active: true },
    ],
    services: [{ id: "corte", shop_id: "s1", duration_minutes: 30 }],
    professional_services: ["ana", "bia"].map((professional_id) => ({
      shop_id: "s1",
      professional_id,
      service_id: "corte",
      duration_minutes: null,
    })),
    professional_regular_schedule: horarioDe("ana"),
    appointments: [],
    barber_schedule_blocks: [],
    appointment_holds: [],
    calendar_busy_blocks: [],
  };
});
afterEach(() => {
  vi.useRealTimers();
});

const grade = (dateISO: string, extra: Record<string, unknown> = {}) =>
  computeShopAvailability({ shopId: "s1", dateISO, durationMinutes: 30, ...extra });
const horasDe = (r: Awaited<ReturnType<typeof grade>>, id: string) =>
  r.slots.filter((s) => s.professional_id === id).map((s) => s.label);

describe("horário próprio do profissional no motor", () => {
  it.each(FUSOS)("%s: a grade oferece o que o banco aceita", async (fuso, desvio) => {
    expect(CASOS.length).toBeGreaterThanOrEqual(30);
    tabelas.shops = [{ id: "s1", timezone: fuso }];
    const respostas = [];
    for (const c of CASOS) {
      const inicio = new Date(`${dataDoDia(c.dow)}T${c.inicio}:00${desvio}`).getTime();
      let naGrade = false;
      // o dia do caso e o anterior, dono da madrugada
      for (const dateISO of [somarDias(dataDoDia(c.dow), -1), dataDoDia(c.dow)]) {
        // a grade não abre um dia que já acabou: a madrugada é vista até o último instante da véspera;
        // com o relógio no início do caso, ele é o primeiro que o motor pode oferecer
        const fimDoDia = new Date(`${somarDias(dateISO, 1)}T00:00:00${desvio}`).getTime() - 1;
        vi.setSystemTime(Math.min(inicio, fimDoDia));
        const dia = await grade(dateISO, { professionalId: "ana" });
        naGrade ||= dia.slots.some((s) => Date.parse(s.starts_at) === inicio);
      }
      respostas.push({ caso: `dia ${c.dow} às ${c.inicio}`, naGrade });
    }
    expect(respostas).toEqual(
      CASOS.map((c) => ({ caso: `dia ${c.dow} às ${c.inicio}`, naGrade: c.cabe })),
    );
  });

  it("quem não tem horário próprio segue o do estabelecimento, na mesma consulta", async () => {
    const dia = await grade(SEGUNDA);
    expect(horasDe(dia, "ana")[0]).toBe("13:00");
    expect(horasDe(dia, "bia")[0]).toBe("09:00");
  });

  it("no dia em que não trabalha é ausente, sem horário riscado", async () => {
    const dia = await grade(TERCA, { incluirOcupados: true });
    expect(dia.ausentes).toEqual(["ana"]);
    expect(horasDe(dia, "ana")).toEqual([]);
    expect(dia.ocupados).toEqual([]);
    expect(horasDe(dia, "bia")[0]).toBe("09:00");
  });

  it("linha antiga, sem 'trabalha', continua sem efeito", async () => {
    tabelas.professional_regular_schedule = horarioDe("ana").map((l) => ({ ...l, trabalha: null }));
    expect(horasDe(await grade(SEGUNDA), "ana")[0]).toBe("09:00");
  });

  it("falha ao ler o horário é falha, nunca 'sem horário próprio'", async () => {
    opcoes = { erros: { "professional_regular_schedule.select": { message: "fora do ar" } } };
    expect(await grade(SEGUNDA)).toEqual({ slots: [], notes: ["availability_dependency_error"] });
  });

  it("na remarcação do cliente vale o mesmo horário", async () => {
    const dia = await grade(SEGUNDA, { professionalId: "ana", somenteNoExpediente: true });
    expect(horasDe(dia, "ana")[0]).toBe("13:00");
  });
});
