/**
 * Lista da remarcação e banco com a MESMA regra de expediente (migração
 * 20261124002030).
 *
 * - Os casos são lidos do bloco "casos-expediente" de
 *   tests/sql/cliente-remarca-expediente.sql, que o banco roda contra
 *   reschedule_appointment_authorized; aqui a mesma tabela é conferida contra
 *   cabeNoExpediente (o espelho em TS) e contra o motor da lista.
 * - O motor com somenteNoExpediente só lista o que cabe; nenhum caso recusado
 *   pelo banco aparece na lista.
 * - A trava (hold) do próprio cliente não esconde o horário; a de outra pessoa
 *   esconde.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

const TZ = "America/Sao_Paulo";
// semana dos casos: segunda 2026-07-06 (São Paulo sem horário de verão: -03:00)
const SEGUNDA = "2026-07-06";

type Caso = { dow: number; inicio: string; duracao: number; aceita: boolean };

/** O bloco de casos do teste SQL, linha a linha. */
function casosDoSql(): Caso[] {
  const sql = readFileSync(resolve(__dirname, "../sql/cliente-remarca-expediente.sql"), "utf8");
  const bloco = /-- casos-expediente:inicio([\s\S]*?)-- casos-expediente:fim/.exec(sql);
  if (!bloco) throw new Error("bloco casos-expediente não encontrado no teste SQL");
  const casos = [...bloco[1].matchAll(/\((\d), '(\d\d:\d\d)', (\d+), (true|false)\)/g)].map(
    (m) => ({ dow: Number(m[1]), inicio: m[2], duracao: Number(m[3]), aceita: m[4] === "true" }),
  );
  // nenhuma linha do bloco fica de fora do padrão
  expect(casos).toHaveLength((bloco[1].match(/\(/g) ?? []).length);
  return casos;
}

/** Expediente da prova (o mesmo do teste SQL). */
const LINHAS = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
  weekday: d,
  // quarta 10:00:30-10:00:00 (abertura igual ao fechamento em minutos: sem expediente) e quinta 00:00-00:00 (24 h), F20
  opens_at:
    d === 6
      ? "09:00:00"
      : d === 5
        ? "20:00:00"
        : d === 3
          ? "10:00:30"
          : d === 4
            ? "00:00:00"
            : null,
  closes_at:
    d === 6
      ? "18:00:00"
      : d === 5
        ? "02:00:00"
        : d === 3
          ? "10:00:00"
          : d === 4
            ? "00:00:00"
            : null,
  break_start: d === 6 ? "12:00:00" : null,
  break_end: d === 6 ? "13:00:00" : null,
  closed: d !== 3 && d !== 4 && d !== 5 && d !== 6,
  shop_id: "s1",
}));

function dataDoDia(dow: number): string {
  const [a, m, d] = SEGUNDA.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d + ((dow - 1 + 7) % 7))).toISOString().slice(0, 10);
}
function instante(dataISO: string, hhmm: string): number {
  return new Date(`${dataISO}T${hhmm}:00-03:00`).getTime();
}

beforeEach(() => {
  fixtures = {};
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-01T00:00:00-03:00"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("remarcação do cliente: lista e banco com a mesma regra de expediente", () => {
  it("o bloco de casos do SQL tem casos aceitos e recusados", () => {
    const casos = casosDoSql();
    expect(casos.length).toBeGreaterThanOrEqual(10);
    expect(casos.some((c) => c.aceita)).toBe(true);
    expect(casos.some((c) => !c.aceita)).toBe(true);
  });

  it("cabeNoExpediente decide cada caso como o banco", async () => {
    const { cabeNoExpediente } = await import("@/lib/availability.server");
    for (const c of casosDoSql()) {
      const ini = instante(dataDoDia(c.dow), c.inicio);
      const fim = ini + c.duracao * 60_000;
      expect(
        cabeNoExpediente(LINHAS, ini, fim, TZ),
        `dia ${c.dow} às ${c.inicio} (${c.duracao} min)`,
      ).toBe(c.aceita);
    }
  });

  it("dia com horário de parede inexistente (salto do horário de verão) não vale, como no banco", async () => {
    const { cabeNoExpediente } = await import("@/lib/availability.server");
    // Nova York: em 2026-03-08 (domingo) o relógio pula de 02:00 para 03:00
    const ny = "America/New_York";
    const domingo = [{ weekday: 0, opens_at: "02:00:00", closes_at: "10:00:00", closed: false }];
    const as4 = (data: string) => new Date(`${data}T04:00:00-04:00`).getTime();
    expect(cabeNoExpediente(domingo, as4("2026-03-08"), as4("2026-03-08") + 3_600_000, ny)).toBe(
      false,
    );
    // no domingo seguinte, 02:00 existe: 04:00 cabe
    expect(cabeNoExpediente(domingo, as4("2026-03-15"), as4("2026-03-15") + 3_600_000, ny)).toBe(
      true,
    );
  });

  it("expediente que passa da meia-noite: ocupação depois das 00:00 conta (atendimento e trava às 01:00)", async () => {
    const { computeShopAvailability } = await import("@/lib/availability.server");
    const sabado = dataDoDia(6);
    const hora = (hhmm: string) => new Date(instante(sabado, hhmm)).toISOString();
    const base = {
      business_hours: LINHAS,
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      barber_schedule_blocks: [],
      calendar_busy_blocks: [],
    };
    const sexta = {
      shopId: "s1",
      dateISO: dataDoDia(5),
      professionalId: "p1",
      durationMinutes: 60,
    };
    // sem nada ocupado, 01:00 de sábado aparece na lista de sexta
    fixtures = { ...base, appointments: [], appointment_holds: [] };
    const livre = await computeShopAvailability(sexta);
    expect(livre.slots.map((s) => s.starts_at)).toContain(hora("01:00"));
    // atendimento às 01:00 de sábado: não aparece
    fixtures = {
      ...base,
      appointments: [
        {
          shop_id: "s1",
          professional_id: "p1",
          starts_at: hora("01:00"),
          ends_at: hora("02:00"),
          status: "confirmed",
        },
      ],
      appointment_holds: [],
    };
    const comAtendimento = await computeShopAvailability(sexta);
    expect(comAtendimento.slots.map((s) => s.starts_at)).not.toContain(hora("01:00"));
    // trava de outra pessoa às 01:00: não aparece
    fixtures = {
      ...base,
      appointments: [],
      appointment_holds: [
        {
          shop_id: "s1",
          professional_id: "p1",
          held_by: "u2",
          starts_at: hora("01:00"),
          ends_at: hora("02:00"),
          expires_at: "2026-07-01T00:10:00-03:00",
        },
      ],
    };
    const comTrava = await computeShopAvailability({ ...sexta, ignorarTravasDe: "u1" });
    expect(comTrava.slots.map((s) => s.starts_at)).not.toContain(hora("01:00"));
  });

  it("o motor só lista o que cabe e nunca um caso que o banco recusa", async () => {
    const { computeShopAvailability, cabeNoExpediente } = await import("@/lib/availability.server");
    fixtures = {
      business_hours: LINHAS,
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
      appointment_holds: [],
      calendar_busy_blocks: [],
    };
    const casos = casosDoSql();
    for (const duracao of [...new Set(casos.map((c) => c.duracao))]) {
      for (const dow of [0, 1, 5, 6]) {
        const out = await computeShopAvailability({
          shopId: "s1",
          dateISO: dataDoDia(dow),
          professionalId: "p1",
          durationMinutes: duracao,
          somenteNoExpediente: true,
        });
        for (const s of out.slots) {
          const ini = new Date(s.starts_at).getTime();
          expect(cabeNoExpediente(LINHAS, ini, ini + duracao * 60_000, TZ), s.starts_at).toBe(true);
        }
        const listados = new Set(out.slots.map((s) => new Date(s.starts_at).getTime()));
        for (const c of casos.filter((x) => !x.aceita && x.duracao === duracao)) {
          expect(listados.has(instante(dataDoDia(c.dow), c.inicio)), `${c.dow} ${c.inicio}`).toBe(
            false,
          );
        }
      }
    }
    // os aceitos que caem na grade do motor aparecem (sábado, 60 min)
    const sabado = await computeShopAvailability({
      shopId: "s1",
      dateISO: dataDoDia(6),
      professionalId: "p1",
      durationMinutes: 60,
      somenteNoExpediente: true,
    });
    const labels = sabado.slots.map((s) => s.label);
    expect(labels).toEqual(expect.arrayContaining(["09:00", "11:00", "17:00"]));
    expect(labels).not.toContain("11:30");
  });

  it("opções da remarcação: duração GRAVADA, sem o próprio horário, sem a própria trava, só no expediente", async () => {
    const { opcoesDaRemarcacao } = await import("@/lib/availability.server");
    const apt = {
      id: "a1",
      shop_id: "s1",
      professional_id: "p1",
      service_id: "sv1",
      // gravado com 50 min (o serviço hoje pode ter outra duração)
      starts_at: "2026-07-11T12:00:00.000Z",
      ends_at: "2026-07-11T12:50:00.000Z",
    };
    expect(opcoesDaRemarcacao(apt, "2026-07-11", "u1")).toEqual({
      shopId: "s1",
      dateISO: "2026-07-11",
      professionalId: "p1",
      serviceId: "sv1",
      durationMinutes: 50,
      excludeAppointmentId: "a1",
      ignorarTravasDe: "u1",
      somenteNoExpediente: true,
      qualquerProfissionalDaLoja: true,
    });
    // duração zero ou negativa: nada a listar (o banco recusa com invalid_time)
    expect(opcoesDaRemarcacao({ ...apt, ends_at: apt.starts_at }, "2026-07-11", "u1")).toBeNull();
    expect(
      opcoesDaRemarcacao({ ...apt, ends_at: "2026-07-11T11:00:00.000Z" }, "2026-07-11", "u1"),
    ).toBeNull();
  });

  it("a duração gravada vence a do serviço no motor", async () => {
    const { computeShopAvailability } = await import("@/lib/availability.server");
    fixtures = {
      business_hours: LINHAS,
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      services: [{ id: "sv1", shop_id: "s1", duration_minutes: 30 }],
      appointments: [],
      barber_schedule_blocks: [],
      appointment_holds: [],
      calendar_busy_blocks: [],
    };
    const out = await computeShopAvailability({
      shopId: "s1",
      dateISO: dataDoDia(6),
      professionalId: "p1",
      serviceId: "sv1",
      durationMinutes: 90,
      somenteNoExpediente: true,
      // como opcoesDaRemarcacao: o atendimento já existe com este profissional
      qualquerProfissionalDaLoja: true,
    });
    for (const s of out.slots) {
      expect(new Date(s.ends_at).getTime() - new Date(s.starts_at).getTime()).toBe(90 * 60_000);
    }
    expect(out.slots.length).toBeGreaterThan(0);
  });

  it("a trava do próprio cliente não esconde o horário; a de outra pessoa esconde", async () => {
    const { computeShopAvailability } = await import("@/lib/availability.server");
    const sabado = dataDoDia(6);
    const trava = (held_by: string, hhmm: string) => ({
      shop_id: "s1",
      professional_id: "p1",
      held_by,
      starts_at: new Date(instante(sabado, hhmm)).toISOString(),
      ends_at: new Date(instante(sabado, hhmm) + 60 * 60_000).toISOString(),
      expires_at: "2026-07-01T00:10:00-03:00",
    });
    fixtures = {
      business_hours: LINHAS,
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
      appointment_holds: [trava("u1", "14:00"), trava("u2", "15:00")],
      calendar_busy_blocks: [],
    };
    const out = await computeShopAvailability({
      shopId: "s1",
      dateISO: sabado,
      professionalId: "p1",
      durationMinutes: 60,
      ignorarTravasDe: "u1",
      somenteNoExpediente: true,
    });
    const labels = out.slots.map((s) => s.label);
    expect(labels).toContain("14:00");
    expect(labels).not.toContain("15:00");
    // sem ignorar ninguém, as duas travas escondem
    const semDono = await computeShopAvailability({
      shopId: "s1",
      dateISO: sabado,
      professionalId: "p1",
      durationMinutes: 60,
    });
    expect(semDono.slots.map((s) => s.label)).not.toContain("14:00");
  });
});
