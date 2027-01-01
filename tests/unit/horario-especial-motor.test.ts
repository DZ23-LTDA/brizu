/**
 * Horário especial de uma data no motor puro (item 1.701): a linha da data substitui a da semana, na
 * grade, na triagem e na conferência "cabe no expediente". Dia fechado continua vencendo (bloqueio).
 */
import { describe, expect, it } from "vitest";
import { resolverDia, triagemDoDia, type DiaDaLoja } from "@/lib/agenda/motor/resolver-dia";
import { cabeNoExpediente, linhaDoDia, type DiaEspecial } from "@/lib/agenda/motor/tempo-da-loja";

const TZ = "America/Sao_Paulo";
// 2026-12-24 é quinta (weekday 4); 2026-12-27 é domingo (weekday 0)
const VESPERA = "2026-12-24";
const DOMINGO = "2026-12-27";
const em = (data: string, hhmm: string) => new Date(`${data}T${hhmm}:00-03:00`).getTime();
const AGORA = em("2026-12-01", "00:00");

const semana = [
  { weekday: 4, opens_at: "09:00", closes_at: "20:00", closed: false },
  { weekday: 0, opens_at: null, closes_at: null, closed: true },
];
const vespera: DiaEspecial = { dia: VESPERA, opens_at: "09:00", closes_at: "14:00" };

const dia = (especiais: DiaEspecial[]): DiaDaLoja => ({
  timeZone: TZ,
  expediente: semana,
  especiais,
  profissionais: [{ id: "p1", name: "Ana" }],
  atendimentos: [],
  bloqueios: [],
  reservas: [],
  agendaExterna: [],
});
const pedido = (dateISO: string) => ({
  dateISO,
  duracaoMin: 60,
  stepMinutes: 60,
  maxPerProfessional: 100,
  somenteNoExpediente: true,
  incluirOcupados: false,
});
const horas = (especiais: DiaEspecial[], data: string) =>
  resolverDia(dia(especiais), pedido(data), AGORA).slots.map((s) => s.label);

describe("linhaDoDia", () => {
  it("a data com horário especial substitui a semana; as outras seguem a semana", () => {
    expect(linhaDoDia(VESPERA, semana, [vespera])).toMatchObject({ closes_at: "14:00" });
    expect(linhaDoDia("2026-12-31", semana, [vespera])).toMatchObject({ closes_at: "20:00" });
  });

  it("dia sem linha nenhuma continua sem linha", () => {
    expect(linhaDoDia("2026-12-25", semana, [vespera])).toBeUndefined();
  });
});

describe("grade no horário especial", () => {
  it("24/12 das 9h às 14h: o último início é 13h, nada às 15h", () => {
    expect(horas([vespera], VESPERA)).toEqual(["09:00", "10:00", "11:00", "12:00", "13:00"]);
  });

  it("sem horário especial, a quinta vai até as 20h", () => {
    expect(horas([], VESPERA)).toContain("19:00");
  });

  it("especial que passa da meia-noite entra na grade da data em que abre", () => {
    const noite = { dia: VESPERA, opens_at: "22:00", closes_at: "02:00" };
    expect(horas([noite], VESPERA)).toEqual(["22:00", "23:00", "00:00", "01:00"]);
  });

  it("abre um domingo fechado na semana, com intervalo", () => {
    const domingo = {
      dia: DOMINGO,
      opens_at: "10:00",
      closes_at: "14:00",
      break_start: "12:00",
      break_end: "13:00",
    };
    expect(horas([domingo], DOMINGO)).toEqual(["10:00", "11:00", "13:00"]);
    expect(resolverDia(dia([]), pedido(DOMINGO), AGORA).notes).toContain(
      "shop_closed_this_weekday",
    );
  });
});

describe("cabeNoExpediente com horário especial", () => {
  const cabe = (data: string, de: string, ate: string, especiais: DiaEspecial[]) =>
    cabeNoExpediente(semana, em(data, de), em(data, ate), TZ, especiais);

  it("15h da véspera não cabe; sem o especial, caberia", () => {
    expect(cabe(VESPERA, "15:00", "16:00", [vespera])).toBe(false);
    expect(cabe(VESPERA, "15:00", "16:00", [])).toBe(true);
  });

  it("especial que passa da meia-noite vale na madrugada seguinte", () => {
    const noite = { dia: VESPERA, opens_at: "18:00", closes_at: "02:00" };
    expect(
      cabeNoExpediente(semana, em("2026-12-25", "00:30"), em("2026-12-25", "01:00"), TZ, [noite]),
    ).toBe(true);
  });
});

describe("triagem", () => {
  const base = (especiais: DiaEspecial[]) => ({
    expediente: [{ weekday: 0, opens_at: null, closes_at: null, closed: true }],
    especiais,
    profissionais: [{ id: "p1", name: "Ana" }],
    quemFaz: null,
    bloqueios: [],
  });
  const perguntar = (especiais: DiaEspecial[]) =>
    triagemDoDia(base(especiais), {
      dateISO: DOMINGO,
      professionalId: null,
      dayStartEpoch: em(DOMINGO, "00:00"),
      dayEndEpoch: em("2026-12-28", "00:00"),
    });

  it("loja sem nenhum dia na semana atende na data com horário especial", () => {
    expect(perguntar([{ dia: DOMINGO, opens_at: "09:00", closes_at: "12:00" }])).toHaveProperty(
      "profissionais",
    );
    expect(perguntar([])).toEqual({ notes: ["business_hours_not_configured"] });
  });
});
