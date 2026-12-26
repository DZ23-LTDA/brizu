/**
 * Uma régua só para o expediente (migração 20261124003256): o que a grade
 * oferece a reserva aceita, e o que ela não oferece a reserva recusa.
 *
 * A semana e os casos são lidos de tests/sql/expediente-uma-regua.sql, que os
 * passa pelos caminhos que gravam no banco; aqui eles passam pela grade
 * pública (computeShopAvailability) e pelo espelho em TypeScript
 * (cabeNoExpediente), no fuso de São Paulo e no de Manaus.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { somarDias } from "@/lib/shop-clock";
import { makeSupabaseMock, type TableFixtures } from "../setup/supabase-mock";

let tabelas: TableFixtures = {};
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return makeSupabaseMock(tabelas);
  },
}));

const SQL = readFileSync(resolve(__dirname, "../sql/expediente-uma-regua.sql"), "utf8");

function bloco(nome: string): string {
  const achado = new RegExp(`-- ${nome}:inicio([\\s\\S]*?)-- ${nome}:fim`).exec(SQL);
  if (!achado) throw new Error(`bloco ${nome} não encontrado no teste SQL`);
  // sem os comentários, que podem ter parênteses
  return achado[1].replace(/--.*$/gm, "");
}
function linhasDe(nome: string): string[][] {
  return [...bloco(nome).matchAll(/\(([^)]*)\)/g)].map((m) =>
    m[1].split(",").map((v) => v.trim().replaceAll("'", "")),
  );
}
const hora = (v: string) => (v === "NULL" ? null : `${v}:00`);

const SEMANA = linhasDe("semana-regua");
const EXPEDIENTE = [0, 1, 2, 3, 4, 5, 6].map((dia) => {
  const linha = SEMANA.find(([dow]) => Number(dow) === dia);
  return {
    shop_id: "s1",
    weekday: dia,
    opens_at: linha ? hora(linha[1]) : null,
    closes_at: linha ? hora(linha[2]) : null,
    break_start: linha ? hora(linha[3]) : null,
    break_end: linha ? hora(linha[4]) : null,
    closed: !linha,
  };
});
const CASOS = linhasDe("casos-regua").map(([dow, inicio, cabe]) => ({
  dow: Number(dow),
  inicio,
  cabe: cabe === "true",
}));

// segunda 2026-07-06 a domingo 2026-07-12
const dataDoDia = (dow: number) => `2026-07-${String(6 + ((dow + 6) % 7)).padStart(2, "0")}`;
const FUSOS = [
  ["America/Sao_Paulo", "-03:00"],
  ["America/Manaus", "-04:00"],
] as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-01T00:00:00-03:00"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("uma régua só para o expediente", () => {
  it("a tabela tem casos dos dois lados da meia-noite, aceitos e recusados", () => {
    expect(SEMANA).toHaveLength(5);
    expect(CASOS.length).toBeGreaterThanOrEqual(30);
    const madrugada = CASOS.filter((c) => c.inicio < "04:00");
    expect(new Set(madrugada.map((c) => c.cabe))).toEqual(new Set([true, false]));
  });

  it.each(FUSOS)("%s: a grade oferece exatamente o que cabe", async (timezone, desvio) => {
    const { computeShopAvailability, cabeNoExpediente } = await import("@/lib/availability.server");
    tabelas = {
      shops: [{ id: "s1", timezone }],
      business_hours: EXPEDIENTE,
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
      appointment_holds: [],
      calendar_busy_blocks: [],
    };
    // a grade da semana inteira: nada do que ela oferece é recusado
    const recusados: string[] = [];
    let oferecidos = 0;
    for (const dow of [1, 2, 3, 4, 5, 6, 0]) {
      const dia = await computeShopAvailability({
        shopId: "s1",
        dateISO: dataDoDia(dow),
        professionalId: "p1",
        durationMinutes: 30,
      });
      for (const s of dia.slots) {
        const [de, ate] = [new Date(s.starts_at).getTime(), new Date(s.ends_at).getTime()];
        oferecidos += 1;
        if (!cabeNoExpediente(EXPEDIENTE, de, ate, timezone)) recusados.push(s.starts_at);
      }
    }
    expect(recusados).toEqual([]);
    expect(oferecidos).toBeGreaterThan(80);

    const respostas = [];
    for (const c of CASOS) {
      const inicio = new Date(`${dataDoDia(c.dow)}T${c.inicio}:00${desvio}`).getTime();
      // a grade salta a duração depois de cada horário (23:30, 00:00) e começa em "agora": com o relógio
      // no início do caso, ele é o primeiro que ela pode oferecer
      let grade = false;
      // o dia do caso e o anterior, dono da madrugada
      for (const dateISO of [somarDias(dataDoDia(c.dow), -1), dataDoDia(c.dow)]) {
        // a grade não abre um dia que já acabou: a madrugada é vista até o último instante da véspera
        const fimDoDia = new Date(`${somarDias(dateISO, 1)}T00:00:00${desvio}`).getTime() - 1;
        vi.setSystemTime(Math.min(inicio, fimDoDia));
        const dia = await computeShopAvailability({
          shopId: "s1",
          dateISO,
          professionalId: "p1",
          durationMinutes: 30,
        });
        grade ||= dia.slots.some((s) => new Date(s.starts_at).getTime() === inicio);
      }
      respostas.push({
        caso: `dia ${c.dow} às ${c.inicio}`,
        grade,
        espelho: cabeNoExpediente(EXPEDIENTE, inicio, inicio + 30 * 60_000, timezone),
      });
    }
    expect(respostas).toEqual(
      CASOS.map((c) => ({ caso: `dia ${c.dow} às ${c.inicio}`, grade: c.cabe, espelho: c.cabe })),
    );
  });
});
