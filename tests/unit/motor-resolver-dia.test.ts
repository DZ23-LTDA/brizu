/**
 * Etapa RESOLVER do motor de horários (src/lib/agenda/motor/resolver-dia.ts): regras puras, sem
 * banco e sem relógio. O comportamento do motor inteiro segue coberto por availability.test.ts,
 * availability-ocupados.test.ts e disponibilidade-idas-ao-banco.test.ts; aqui ficam a triagem, o
 * ponto de extensão da jornada por profissional e o custo do cálculo.
 */
import { describe, expect, it } from "vitest";
import {
  resolverDia,
  triagemDoDia,
  type BaseDoDia,
  type DiaDaLoja,
  type PedidoDoDia,
} from "@/lib/agenda/motor/resolver-dia";

// sábado, weekday 6; America/Sao_Paulo está em -03:00 nessa data
const DATE = "2026-07-04";
const TZ = "America/Sao_Paulo";
const naData = (hhmm: string) => new Date(`${DATE}T${hhmm}:00-03:00`);
const iso = (hhmm: string) => naData(hhmm).toISOString();
const epoch = (hhmm: string) => naData(hhmm).getTime();
/** três dias antes: nenhum horário do dia fica no passado */
const AGORA = new Date("2026-07-01T00:00:00-03:00").getTime();

const expediente = [{ weekday: 6, opens_at: "09:00", closes_at: "12:00", closed: false }];
const ana = { id: "p1", name: "Ana" };
const bia = { id: "p2", name: "Bia" };

function dia(parcial: Partial<DiaDaLoja> = {}): DiaDaLoja {
  return {
    timeZone: TZ,
    expediente,
    profissionais: [ana],
    atendimentos: [],
    bloqueios: [],
    reservas: [],
    agendaExterna: [],
    ...parcial,
  };
}
function pedido(parcial: Partial<PedidoDoDia> = {}): PedidoDoDia {
  return {
    dateISO: DATE,
    duracaoMin: 30,
    stepMinutes: 15,
    maxPerProfessional: 200,
    somenteNoExpediente: false,
    incluirOcupados: false,
    ...parcial,
  };
}
const rotulos = (d: DiaDaLoja, p: PedidoDoDia = pedido(), agora = AGORA) =>
  resolverDia(d, p, agora).slots.map((s) => `${s.professional_id} ${s.label}`);

describe("triagemDoDia", () => {
  const base = (parcial: Partial<BaseDoDia> = {}): BaseDoDia => ({
    expediente,
    profissionais: [ana, bia],
    quemFaz: null,
    bloqueios: [],
    ...parcial,
  });
  const limites = {
    dateISO: DATE,
    professionalId: null,
    dayStartEpoch: epoch("00:00"),
    dayEndEpoch: epoch("00:00") + 24 * 60 * 60_000,
  };

  it("sem expediente em nenhum dia: business_hours_not_configured, antes de tudo", () => {
    expect(triagemDoDia(base({ expediente: [], profissionais: [] }), limites)).toEqual({
      notes: ["business_hours_not_configured"],
    });
  });

  it("sem profissionais ativos: no_active_professionals", () => {
    expect(triagemDoDia(base({ profissionais: [] }), limites)).toEqual({
      notes: ["no_active_professionals"],
    });
  });

  it("profissional pedido fora da lista, ou ninguém faz o serviço: professional_not_found", () => {
    expect(triagemDoDia(base(), { ...limites, professionalId: "p9" })).toEqual({
      notes: ["professional_not_found"],
    });
    expect(triagemDoDia(base({ quemFaz: new Set() }), limites)).toEqual({
      notes: ["professional_not_found"],
    });
  });

  it("com serviço, só quem o faz; com profissional pedido, só ele", () => {
    expect(triagemDoDia(base({ quemFaz: new Set(["p2"]) }), limites)).toEqual({
      profissionais: [bia],
    });
    expect(triagemDoDia(base(), { ...limites, professionalId: "p1" })).toEqual({
      profissionais: [ana],
    });
  });

  it("loja fechada no dia: só o bloqueio da loja inteira, com a marca do dia, cobrindo o dia todo", () => {
    const fechado = {
      professional_id: null,
      starts_at: new Date(limites.dayStartEpoch).toISOString(),
      ends_at: new Date(limites.dayEndEpoch).toISOString(),
      reason: `feriado_nacional:${DATE}`,
    };
    expect(triagemDoDia(base({ bloqueios: [fechado] }), limites)).toEqual({
      notes: ["shop_closed_holiday"],
    });
    // de um profissional, sem a marca, ou só de parte do dia: não é dia fechado
    for (const b of [
      { ...fechado, professional_id: "p1" },
      { ...fechado, reason: "Reforma" },
      { ...fechado, ends_at: iso("12:00") },
    ]) {
      expect(triagemDoDia(base({ bloqueios: [b] }), limites)).toEqual({
        profissionais: [ana, bia],
      });
    }
  });
});

describe("resolverDia", () => {
  it("dia livre: a grade do serviço, do abrir ao fechar", () => {
    expect(rotulos(dia())).toEqual([
      "p1 09:00",
      "p1 09:30",
      "p1 10:00",
      "p1 10:30",
      "p1 11:00",
      "p1 11:30",
    ]);
  });

  it("não lê o relógio: o instante de agora é o que chega", () => {
    expect(rotulos(dia(), pedido(), epoch("10:10"))).toEqual(["p1 10:15", "p1 10:45", "p1 11:15"]);
  });

  it("atendimento, reserva, bloqueio e agenda externa tiram o horário de quem os tem", () => {
    const d = dia({
      profissionais: [ana, bia],
      atendimentos: [{ professional_id: "p1", starts_at: iso("09:00"), ends_at: iso("10:00") }],
      reservas: [{ professional_id: "p1", starts_at: iso("10:00"), ends_at: iso("10:30") }],
      bloqueios: [{ professional_id: "p1", starts_at: iso("10:30"), ends_at: iso("11:00") }],
      agendaExterna: [{ professional_id: "p1", start_time: iso("11:00"), end_time: iso("11:30") }],
    });
    expect(rotulos(d).filter((r) => r.startsWith("p1"))).toEqual(["p1 11:30"]);
    expect(rotulos(d).filter((r) => r.startsWith("p2"))).toHaveLength(6);
  });

  it("dia da semana sem expediente: shop_closed_this_weekday", () => {
    expect(resolverDia(dia(), pedido({ dateISO: "2026-07-05" }), AGORA)).toEqual({
      slots: [],
      notes: ["shop_closed_this_weekday"],
    });
  });

  it("dia cheio: fully_booked", () => {
    const d = dia({
      atendimentos: [{ professional_id: "p1", starts_at: iso("09:00"), ends_at: iso("12:00") }],
    });
    expect(resolverDia(d, pedido(), AGORA)).toEqual({ slots: [], notes: ["fully_booked"] });
  });
});

describe("resolverDia: jornada por profissional (ponto de extensão)", () => {
  it("sem jornada informada: segue só o expediente da loja", () => {
    expect(rotulos(dia({ jornadas: {} }))).toEqual(rotulos(dia()));
    expect(rotulos(dia({ profissionais: [ana, bia], jornadas: { p1: [] } }))).toEqual(
      rotulos(dia({ profissionais: [bia] })),
    );
  });

  it("com jornada: só horário inteiro dentro de UMA janela", () => {
    const d = dia({
      jornadas: {
        p1: [
          [epoch("09:30"), epoch("10:15")],
          [epoch("11:00"), epoch("12:00")],
        ],
      },
    });
    // depois das 09:30 o próximo da grade é 10:00, que passaria das 10:15: não cabe
    expect(rotulos(d)).toEqual(["p1 09:30", "p1 11:00", "p1 11:30"]);
    expect(rotulos(d, pedido({ duracaoMin: 15 }))).toEqual([
      "p1 09:30",
      "p1 09:45",
      "p1 10:00",
      "p1 11:00",
      "p1 11:15",
      "p1 11:30",
      "p1 11:45",
    ]);
  });

  it("a janela nunca abre a loja fora de hora", () => {
    const d = dia({ jornadas: { p1: [[epoch("07:00"), epoch("09:30")]] } });
    expect(rotulos(d)).toEqual(["p1 09:00"]);
  });

  it("janelas fora de ordem ou sobrepostas valem como a união", () => {
    const d = dia({
      jornadas: {
        p1: [
          [epoch("10:30"), epoch("11:30")],
          [epoch("09:00"), epoch("10:00")],
          [epoch("09:30"), epoch("10:30")],
        ],
      },
    });
    expect(rotulos(d)).toEqual(["p1 09:00", "p1 09:30", "p1 10:00", "p1 10:30", "p1 11:00"]);
  });

  it("lista vazia: não atende no dia; com os tomados pedidos, entra em ausentes", () => {
    const d = dia({ profissionais: [ana, bia], jornadas: { p1: [] } });
    const out = resolverDia(d, pedido({ incluirOcupados: true }), AGORA);
    expect(out.slots.every((s) => s.professional_id === "p2")).toBe(true);
    expect(out.ausentes).toEqual(["p1"]);
    expect(out.ocupados).toEqual([]);
  });

  it("fora da janela não é horário tomado: não aparece riscado", () => {
    const d = dia({
      jornadas: { p1: [[epoch("09:00"), epoch("11:00")]] },
      atendimentos: [{ professional_id: "p1", starts_at: iso("09:00"), ends_at: iso("09:30") }],
    });
    const out = resolverDia(d, pedido({ incluirOcupados: true }), AGORA);
    expect(out.ocupados?.map((o) => o.label)).toEqual(["09:00"]);
    expect(out.slots.map((s) => s.label)).toEqual(["09:30", "10:00", "10:30"]);
    expect(out.ausentes).toEqual([]);
  });
});

describe("resolverDia: o fuso é o da loja", () => {
  // o mesmo relógio de parede (09:00 às 12:00) em quatro fusos: muda o instante, nunca o rótulo
  it.each([
    ["America/Noronha", 11],
    ["America/Sao_Paulo", 12],
    ["America/Manaus", 13],
    ["America/Rio_Branco", 14],
  ])("%s: 09:00 na loja são %i:00 em UTC", (timeZone, horaUtc) => {
    const utc = (minutos: number) => Date.UTC(2026, 6, 4, horaUtc, minutos);
    const instante = (minutos: number) => new Date(utc(minutos)).toISOString();
    const d = dia({
      timeZone,
      // conflito por instante: das 10:00 às 10:30 na loja
      atendimentos: [{ professional_id: "p1", starts_at: instante(60), ends_at: instante(90) }],
    });
    for (const somenteNoExpediente of [false, true]) {
      const { slots } = resolverDia(d, pedido({ somenteNoExpediente }), AGORA);
      expect(slots.map((s) => s.label)).toEqual(["09:00", "09:30", "10:30", "11:00", "11:30"]);
      expect(slots[0]?.starts_at).toBe(instante(0));
    }
    // "agora" é instante: às 10:45 da loja sobram os horários a partir das 10:45
    expect(rotulos(d, pedido(), utc(105))).toEqual(["p1 10:45", "p1 11:15"]);
  });

  it("expediente que passa da meia-noite segue o dia da loja", () => {
    const d = dia({
      timeZone: "America/Rio_Branco",
      expediente: [{ weekday: 6, opens_at: "23:00", closes_at: "01:00", closed: false }],
    });
    const { slots } = resolverDia(d, pedido(), AGORA);
    expect(slots.map((s) => s.label)).toEqual(["23:00", "23:30", "00:00", "00:30"]);
    expect(slots[0]?.starts_at).toBe("2026-07-05T04:00:00.000Z");
  });

  it("data com horário de verão: vale o deslocamento daquele dia", () => {
    // sábado, 01/12/2018: São Paulo em -02:00, Manaus sem horário de verão
    const p = pedido({ dateISO: "2018-12-01" });
    const primeiro = (timeZone: string) =>
      resolverDia(dia({ timeZone }), p, Date.UTC(2018, 10, 28)).slots[0]?.starts_at;
    expect(primeiro("America/Sao_Paulo")).toBe("2018-12-01T11:00:00.000Z");
    expect(primeiro("America/Manaus")).toBe("2018-12-01T13:00:00.000Z");
  });

  // LIMITE CONHECIDO (G0 do fuso), não é o comportamento desejado. Hoje o Brasil não tem horário
  // de verão. Quando tinha, ele começava à meia-noite: o 00:00 de 04/11/2018 não existiu em São
  // Paulo. A véspera falha aqui, porque o dia termina numa hora que não existe; o próprio dia sai
  // certo daqui, mas a etapa LER o barra antes, porque ele começa nessa hora. Se o horário de
  // verão voltar, corrija as duas etapas e troque este teste.
  it.each([
    ["2018-11-03", ["shop_timezone_invalid"]],
    ["2018-11-04", []],
    ["2018-11-05", []],
  ])("limite: horário de verão que começa à meia-noite, %s", (dateISO, notes) => {
    const todoDia = Array.from({ length: 7 }, (_, weekday) => ({ ...expediente[0]!, weekday }));
    const out = resolverDia(
      dia({ expediente: todoDia }),
      pedido({ dateISO }),
      Date.UTC(2018, 10, 1),
    );
    expect(out.notes).toEqual(notes);
    expect(out.slots.length > 0).toBe(notes.length === 0);
  });

  it.each(["", "Terra/Media"])("fuso vazio ou inválido (%j): nunca cai em Brasília", (timeZone) => {
    expect(resolverDia(dia({ timeZone }), pedido(), AGORA)).toEqual({
      slots: [],
      notes: ["shop_timezone_invalid"],
    });
  });
});

describe("resolverDia: custo do cálculo", () => {
  it("dia carregado (20 profissionais, 12 h, passo de 5 min): menos de 20 ms por chamada", () => {
    const profissionais = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
    const minuto = (m: number) => new Date(epoch("08:00") + m * 60_000).toISOString();
    // cada um com a agenda picada: 20 min ocupados a cada 45
    const atendimentos = profissionais.flatMap((p) =>
      Array.from({ length: 16 }, (_, k) => ({
        professional_id: p.id,
        starts_at: minuto(k * 45),
        ends_at: minuto(k * 45 + 20),
      })),
    );
    const d = dia({
      expediente: [{ weekday: 6, opens_at: "08:00", closes_at: "20:00", closed: false }],
      profissionais,
      atendimentos,
    });
    const p = pedido({ duracaoMin: 25, stepMinutes: 5, incluirOcupados: true });
    resolverDia(d, p, AGORA); // aquece
    // a melhor volta, não a média: a média mede a carga da máquina, não a função
    let melhor = Infinity;
    let horarios = 0;
    for (let i = 0; i < 20; i += 1) {
      const inicio = performance.now();
      horarios = resolverDia(d, p, AGORA).slots.length;
      melhor = Math.min(melhor, performance.now() - inicio);
    }
    expect(horarios).toBeGreaterThan(0);
    expect(melhor).toBeLessThan(20);
  });
});
