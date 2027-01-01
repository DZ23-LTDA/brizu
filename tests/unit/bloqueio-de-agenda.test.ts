import { beforeEach, describe, expect, it, vi } from "vitest";

import { faixaDoBloqueio } from "@/components/agenda/grade-dia";
import {
  ERRO_DATA,
  ERRO_DATA_FINAL,
  ERRO_DURACAO,
  ERRO_HORA,
  ERRO_HORA_FINAL,
  ERRO_MOTIVO,
  ERRO_PASSADO,
  ERRO_SEM_DATA_NO_PERIODO,
  ERRO_TEXTO_RESERVADO,
  type FormularioDoBloqueio,
  bloqueioNoDia,
  erroDoTexto,
  periodoDoBloqueio,
  quandoComeca,
  repeticaoDoBloqueio,
  restoDeHoje,
  rotuloDaRepeticao,
  rotuloDoPeriodo,
  separarRepeticoes,
  textoReservado,
  tituloNaGrade,
} from "@/lib/agenda/bloqueio";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
const avisar = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/agenda/aviso-de-bloqueio.server", () => ({ avisarGestaoDoBloqueio: avisar }));

const agendaV2 = await import("@/lib/agenda-v2.functions");
type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const criar = agendaV2.createScheduleBlock as unknown as Fn;
const conferir = agendaV2.atendimentosNoBloqueio as unknown as Fn;
const listar = agendaV2.listScheduleBlocks as unknown as Fn;
const conferirSemanal = agendaV2.atendimentosNoBloqueioSemanal as unknown as Fn;
const criarSemanal = agendaV2.createWeeklyBlock as unknown as Fn;
const encerrar = agendaV2.endWeeklyBlock as unknown as Fn;
const remover = agendaV2.deleteScheduleBlock as unknown as Fn;

const AGORA = new Date("2026-12-24T15:00:00Z");
const FORM: FormularioDoBloqueio = {
  motivo: "ferias",
  qual: "",
  detalhe: "",
  profissionalId: "",
  quando: "varios_dias",
  diaDaSemana: 1,
  semFim: true,
  de: "2027-01-05",
  ate: "2027-01-19",
  diaInteiro: true,
  inicio: "12:00",
  fim: "13:00",
};

describe("período do bloqueio, no relógio da loja", () => {
  it("férias de 15 dias: da meia-noite do primeiro à meia-noite depois do último", () => {
    expect(periodoDoBloqueio(FORM, FUSO_PLATAFORMA, AGORA)).toEqual({
      ok: true,
      startsAt: "2027-01-05T03:00:00.000Z",
      endsAt: "2027-01-20T03:00:00.000Z",
    });
  });

  it("um dia inteiro e um dia com hora", () => {
    const umDia = { ...FORM, quando: "um_dia" as const, ate: "" };
    expect(periodoDoBloqueio(umDia, FUSO_PLATAFORMA, AGORA)).toMatchObject({
      startsAt: "2027-01-05T03:00:00.000Z",
      endsAt: "2027-01-06T03:00:00.000Z",
    });
    expect(
      periodoDoBloqueio({ ...umDia, diaInteiro: false }, FUSO_PLATAFORMA, AGORA),
    ).toMatchObject({
      startsAt: "2027-01-05T15:00:00.000Z",
      endsAt: "2027-01-05T16:00:00.000Z",
    });
  });

  it("na loja de Manaus o dia vai de meia-noite a meia-noite de lá, e a hora é a de lá", () => {
    expect(periodoDoBloqueio(FORM, "America/Manaus", AGORA)).toEqual({
      ok: true,
      startsAt: "2027-01-05T04:00:00.000Z",
      endsAt: "2027-01-20T04:00:00.000Z",
    });
    const almoco = { ...FORM, quando: "um_dia" as const, diaInteiro: false };
    expect(periodoDoBloqueio(almoco, "America/Manaus", AGORA)).toMatchObject({
      startsAt: "2027-01-05T16:00:00.000Z",
      endsAt: "2027-01-05T17:00:00.000Z",
    });
  });

  it("1 ano cabe; um dia a mais não", () => {
    expect(periodoDoBloqueio({ ...FORM, ate: "2028-01-05" }, FUSO_PLATAFORMA, AGORA).ok).toBe(true);
    expect(periodoDoBloqueio({ ...FORM, ate: "2028-01-07" }, FUSO_PLATAFORMA, AGORA)).toEqual({
      ok: false,
      erro: ERRO_DURACAO,
    });
  });

  it.each<[Partial<FormularioDoBloqueio>, string]>([
    [{ ate: "2027-01-04" }, ERRO_DATA_FINAL],
    [{ de: "" }, ERRO_DATA],
    [{ ate: "2027-02-31" }, ERRO_DATA],
    [{ de: "2026-12-01", ate: "2026-12-10" }, ERRO_PASSADO],
    [{ quando: "um_dia", diaInteiro: false, inicio: "13:00", fim: "13:00" }, ERRO_HORA_FINAL],
    [{ quando: "um_dia", diaInteiro: false, inicio: "" }, ERRO_HORA],
  ])("recusa %o", (parte, erro) => {
    expect(periodoDoBloqueio({ ...FORM, ...parte }, FUSO_PLATAFORMA, AGORA)).toEqual({
      ok: false,
      erro,
    });
  });

  it("férias que já começaram ainda podem ser lançadas", () => {
    expect(
      periodoDoBloqueio({ ...FORM, de: "2026-12-20", ate: "2026-12-24" }, FUSO_PLATAFORMA, AGORA)
        .ok,
    ).toBe(true);
  });
});

describe("bloqueio que repete toda semana", () => {
  // 05/01/2027 é terça
  const SEMANAL = { ...FORM, quando: "toda_semana" as const };

  it("toda segunda, sem data para acabar: o 'Até' que sobrou no formulário não vai", () => {
    expect(repeticaoDoBloqueio(SEMANAL, FUSO_PLATAFORMA, AGORA)).toEqual({
      ok: true,
      repeticao: { diaDaSemana: 1, valeDe: "2027-01-05" },
    });
  });

  it("com hora e com data para acabar", () => {
    const form = { ...SEMANAL, semFim: false, diaInteiro: false };
    expect(repeticaoDoBloqueio(form, FUSO_PLATAFORMA, AGORA)).toEqual({
      ok: true,
      repeticao: {
        diaDaSemana: 1,
        valeDe: "2027-01-05",
        valeAte: "2027-01-19",
        inicio: "12:00",
        fim: "13:00",
      },
    });
  });

  it("hoje é o da loja: no fuso do Acre ainda é a véspera", () => {
    const cedo = new Date("2026-12-24T04:00:00Z"); // 01:00 em Brasília, 23:00 do dia 23 no Acre
    const ontem = { ...SEMANAL, de: "2026-12-23" };
    expect(repeticaoDoBloqueio(ontem, FUSO_PLATAFORMA, cedo).ok).toBe(false);
    expect(repeticaoDoBloqueio(ontem, "America/Rio_Branco", cedo).ok).toBe(true);
  });

  it("começar hoje vale", () => {
    expect(repeticaoDoBloqueio({ ...SEMANAL, de: "2026-12-24" }, FUSO_PLATAFORMA, AGORA).ok).toBe(
      true,
    );
  });

  it.each<[Partial<FormularioDoBloqueio>, string]>([
    [{ de: "2026-12-23" }, ERRO_PASSADO],
    [{ de: "" }, ERRO_DATA],
    [{ semFim: false, ate: "" }, ERRO_DATA],
    [{ semFim: false, ate: "2027-01-04" }, ERRO_DATA_FINAL],
    [{ semFim: false, ate: "2027-01-10" }, ERRO_SEM_DATA_NO_PERIODO],
    [{ diaInteiro: false, inicio: "" }, ERRO_HORA],
    [{ diaInteiro: false, fim: "12:00" }, ERRO_HORA_FINAL],
  ])("recusa %o", (parte, erro) => {
    expect(repeticaoDoBloqueio({ ...SEMANAL, ...parte }, FUSO_PLATAFORMA, AGORA)).toEqual({
      ok: false,
      erro,
    });
  });

  it("rótulo: gênero do dia, hora e fim", () => {
    const serie = { dia_da_semana: 1, inicio: null, fim: null, vale_ate: null };
    expect(rotuloDaRepeticao(serie)).toBe("Toda segunda-feira, dia inteiro, sem data para acabar");
    expect(
      rotuloDaRepeticao({
        dia_da_semana: 6,
        inicio: "12:00:00",
        fim: "13:30:00",
        vale_ate: "2027-06-30",
      }),
    ).toBe("Todo sábado, 12:00 às 13:30, até 30/06/2027");
  });

  it("junta as datas da mesma repetição e deixa os avulsos à parte", () => {
    const lista = [
      { id: "a", serie_id: "s1" },
      { id: "b", serie_id: null },
      { id: "c", serie_id: "s2" },
      { id: "d", serie_id: "s1" },
    ];
    const { avulsos, repeticoes } = separarRepeticoes(lista);
    expect(avulsos.map((b) => b.id)).toEqual(["b"]);
    expect(repeticoes.map((r) => r.map((b) => b.id))).toEqual([["a", "d"], ["c"]]);
  });
});

describe("textos do bloqueio", () => {
  it("'outro' exige o motivo; o detalhe não pode imitar a marca do sistema", () => {
    expect(erroDoTexto("outro", "  ", "")).toBe(ERRO_MOTIVO);
    expect(erroDoTexto("outro", "Curso", "")).toBeNull();
    for (const t of [
      "gcal:abc",
      " GCAL : x",
      "feriado_nacional:2027-01-01",
      "feriado:x",
      "dia_fechado:2027-01-02",
    ]) {
      expect(textoReservado(t)).toBe(true);
      expect(erroDoTexto("folga", "", t)).toBe(ERRO_TEXTO_RESERVADO);
    }
    expect(erroDoTexto("folga", "", "feriado prolongado na cidade")).toBeNull();
  });

  it("rótulo do período em cada formato", () => {
    const r = (de: string, ate: string) => rotuloDoPeriodo(de, ate, "America/Sao_Paulo");
    expect(r("2027-01-05T03:00:00Z", "2027-01-20T03:00:00Z")).toBe(
      "05/01/2027 a 19/01/2027, dia inteiro",
    );
    expect(r("2027-01-05T03:00:00Z", "2027-01-06T03:00:00Z")).toBe("05/01/2027, dia inteiro");
    expect(r("2027-01-05T15:00:00Z", "2027-01-05T16:00:00Z")).toBe("05/01/2027, 12:00 às 13:00");
    expect(r("2027-01-05T23:00:00Z", "2027-01-06T03:00:00Z")).toBe("05/01/2027, 20:00 às 24:00");
    expect(r("2027-01-05T15:00:00Z", "2027-01-07T16:00:00Z")).toBe(
      "05/01/2027, 12:00, até 07/01/2027, 13:00",
    );
  });

  it("no relógio de Manaus: o mesmo período escrito com o dia e a hora de lá", () => {
    const manaus = "America/Manaus";
    expect(rotuloDoPeriodo("2027-01-05T04:00:00Z", "2027-01-20T04:00:00Z", manaus)).toBe(
      "05/01/2027 a 19/01/2027, dia inteiro",
    );
    expect(rotuloDoPeriodo("2027-01-05T16:00:00Z", "2027-01-05T17:00:00Z", manaus)).toBe(
      "05/01/2027, 12:00 às 13:00",
    );
    expect(quandoComeca("2027-01-06T03:30:00Z", manaus)).toBe("05/01/2027 às 23:30");
  });

  it("atestado não aparece escrito na grade, que fica à vista no balcão", () => {
    expect(tituloNaGrade("Atestado")).toBe("Ausente");
    expect(tituloNaGrade("atestado médico")).toBe("Ausente");
    expect(tituloNaGrade("Férias")).toBe("Férias");
  });
});

describe("bloqueio em cada dia que ele cobre", () => {
  const ferias = { starts_at: "2027-01-05T03:00:00Z", ends_at: "2027-01-20T03:00:00Z" };

  it("férias: do primeiro ao último dia, e não na véspera nem na volta", () => {
    const dias = ["2027-01-04", "2027-01-05", "2027-01-12", "2027-01-19", "2027-01-20"];
    expect(dias.map((d) => bloqueioNoDia(ferias, d, FUSO_PLATAFORMA))).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
  });

  it("vale o dia da loja: 23:00 em Manaus já é o dia seguinte em Brasília", () => {
    const curso = { starts_at: "2026-12-25T03:00:00Z", ends_at: "2026-12-25T03:30:00Z" };
    expect(bloqueioNoDia(curso, "2026-12-24", "America/Manaus")).toBe(true);
    expect(bloqueioNoDia(curso, "2026-12-25", "America/Manaus")).toBe(false);
    expect(bloqueioNoDia(curso, "2026-12-25", FUSO_PLATAFORMA)).toBe(true);
  });
});

describe("bloqueio na grade do dia", () => {
  const ALTURA = 13 * 96; // 9h às 22h
  const ferias = { starts_at: "2027-01-05T03:00:00Z", ends_at: "2027-01-20T03:00:00Z" };

  it("no meio das férias ocupa o dia inteiro da grade, e só ele", () => {
    for (const dia of ["2027-01-05", "2027-01-12", "2027-01-19"]) {
      expect(faixaDoBloqueio(ferias, dia, 9, ALTURA, "America/Sao_Paulo")).toEqual({
        top: 0,
        height: ALTURA,
      });
    }
  });

  it("na véspera e no dia da volta não desenha nada", () => {
    expect(faixaDoBloqueio(ferias, "2027-01-04", 9, ALTURA, "America/Sao_Paulo")).toBeNull();
    expect(faixaDoBloqueio(ferias, "2027-01-20", 9, ALTURA, "America/Sao_Paulo")).toBeNull();
  });

  it("na loja de Manaus a faixa segue o relógio de lá", () => {
    const almoco = { starts_at: "2027-01-05T16:00:00Z", ends_at: "2027-01-05T17:00:00Z" };
    expect(faixaDoBloqueio(almoco, "2027-01-05", 9, ALTURA, "America/Manaus")).toEqual({
      top: 3 * 96,
      height: 96,
    });
  });

  it("almoço: a posição de sempre", () => {
    const almoco = { starts_at: "2027-01-05T15:00:00Z", ends_at: "2027-01-05T16:00:00Z" };
    expect(faixaDoBloqueio(almoco, "2027-01-05", 9, ALTURA, "America/Sao_Paulo")).toEqual({
      top: 3 * 96,
      height: 96,
    });
  });
});

const LOJA = "11111111-1111-4111-8111-111111111111";
const PROF = "22222222-2222-4222-8222-222222222222";
type Resposta = { data: unknown; error: unknown; count?: number };
let chamadas: Array<[string, unknown[]]> = [];
let respostas: Record<string, Resposta | Resposta[]> = {};

const supabase = {
  from: (tabela: string) => {
    const proxima = () => {
      const r = respostas[tabela];
      return Promise.resolve(Array.isArray(r) ? r.shift()! : (r ?? { data: null, error: null }));
    };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "gt", "lt", "order", "limit", "range"]) {
      q[m] = (...a: unknown[]) => {
        chamadas.push([`${tabela}.${m}`, a]);
        return q;
      };
    }
    q.delete = () => q;
    q.maybeSingle = proxima;
    q.then = (ok: (v: unknown) => unknown, ruim?: (e: unknown) => unknown) =>
      proxima().then(ok, ruim);
    return q;
  },
};
const rpc = vi.fn();
const context = { supabase: { ...supabase, rpc }, userId: "u1" };
const PERIODO = {
  shopId: LOJA,
  startsAt: "2027-01-05T03:00:00.000Z",
  endsAt: "2027-01-20T03:00:00.000Z",
};

describe("servidor do bloqueio", () => {
  beforeEach(() => {
    chamadas = [];
    respostas = {};
    rpc.mockReset();
  });

  it("um lançamento só para 15 dias, com o motivo como título; devolve quem ficou embaixo", async () => {
    const a = { id: "a1", starts_at: "2027-01-11T12:00:00Z", servico: null, profissional: "Bia" };
    rpc.mockResolvedValue({
      data: {
        ok: true,
        id: "b1",
        marcados: { total: 1, atendimentos: [{ ...a, cliente: null }] },
      },
      error: null,
    });
    expect(
      await criar({
        data: { ...PERIODO, professionalId: PROF, motivo: "ferias", detalhe: " viagem " },
        context,
      }),
    ).toEqual({ total: 1, atendimentos: [{ ...a, cliente: "Cliente" }] });
    expect(rpc.mock.calls).toEqual([
      [
        "brizu_criar_bloqueio",
        {
          _shop_id: LOJA,
          _professional_id: PROF,
          _starts_at: PERIODO.startsAt,
          _ends_at: PERIODO.endsAt,
          _titulo: "Férias",
          _detalhe: "viagem",
        },
      ],
    ]);
  });

  it.each([
    ["PROFISSIONAL", /não é deste estabelecimento/],
    ["JA_EXISTE", /já existe/],
    ["SEM_PERMISSAO", /permissão/],
    ["SOMENTE_LEITURA", /modo de leitura/],
    ["PERIODO", /já passou/],
    ["CODIGO_NOVO", /Não deu para bloquear/],
  ])("recusa %s do banco vira frase", async (code, frase) => {
    rpc.mockResolvedValue({ data: { ok: false, code }, error: null });
    await expect(criar({ data: { ...PERIODO, motivo: "folga" }, context })).rejects.toThrow(frase);
  });

  it.each([
    [{ motivo: "folga", detalhe: "gcal:evento" }, ERRO_TEXTO_RESERVADO],
    [{ motivo: "outro", qual: " " }, ERRO_MOTIVO],
    [{ motivo: "folga", endsAt: PERIODO.startsAt }, ERRO_HORA_FINAL],
    [{ motivo: "folga", endsAt: "2028-03-01T03:00:00.000Z" }, ERRO_DURACAO],
  ])("recusa também no servidor: %o", async (parte, erro) => {
    await expect(criar({ data: { ...PERIODO, ...parte }, context })).rejects.toThrow(erro);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("erro do banco sobe para a tela traduzir", async () => {
    const erro = { code: "42501", message: "row-level security" };
    rpc.mockResolvedValue({ data: null, error: erro });
    await expect(criar({ data: { ...PERIODO, motivo: "folga" }, context })).rejects.toBe(erro);
  });

  it("lista os atendimentos EM ABERTO que o período pega, do profissional, com o total", async () => {
    respostas = {
      appointments: {
        data: [
          {
            id: "a1",
            starts_at: "2027-01-06T12:00:00Z",
            client: { name: "Ana" },
            service: { name: "Massagem" },
            professional: null,
          },
        ],
        count: 73,
        error: null,
      },
    };
    expect(await conferir({ data: { ...PERIODO, professionalId: PROF }, context })).toEqual({
      total: 73,
      atendimentos: [
        {
          id: "a1",
          starts_at: "2027-01-06T12:00:00Z",
          cliente: "Ana",
          servico: "Massagem",
          profissional: null,
        },
      ],
    });
    expect(chamadas).toContainEqual(["appointments.in", ["status", ["pending", "confirmed"]]]);
    expect(chamadas).toContainEqual(["appointments.gt", ["ends_at", PERIODO.startsAt]]);
    expect(chamadas).toContainEqual(["appointments.lt", ["starts_at", PERIODO.endsAt]]);
    expect(chamadas).toContainEqual(["appointments.eq", ["professional_id", PROF]]);
  });

  it("bloqueio da loja inteira confere todos os profissionais", async () => {
    respostas = { appointments: { data: [], count: 0, error: null } };
    await conferir({ data: PERIODO, context });
    expect(chamadas.some(([n, a]) => n === "appointments.eq" && a[0] === "professional_id")).toBe(
      false,
    );
  });

  it("período invertido não vira 'nenhum atendimento'", async () => {
    const data = { ...PERIODO, startsAt: PERIODO.endsAt, endsAt: PERIODO.startsAt };
    await expect(conferir({ data, context })).rejects.toThrow(ERRO_HORA_FINAL);
  });

  it("falha ao conferir sobe (nunca vira 'nenhum atendimento')", async () => {
    respostas = { appointments: { data: null, error: new Error("falhou") } };
    await expect(conferir({ data: PERIODO, context })).rejects.toThrow("falhou");
  });

  it("a lista passa das 1.000 linhas que o PostgREST devolve por vez", async () => {
    const cheia = Array.from({ length: 1000 }, (_, i) => ({ id: `b${i}` }));
    respostas = {
      barber_schedule_blocks: [
        { data: cheia, error: null },
        { data: [{ id: "ultimo" }], error: null },
      ],
    };
    const lista = (await listar({ data: { shopId: LOJA }, context })) as Array<{ id: string }>;
    expect(lista).toHaveLength(1001);
    // lida do mais novo para o mais antigo, devolvida em ordem de data
    expect(lista[0]?.id).toBe("ultimo");
    expect(chamadas).toContainEqual([
      "barber_schedule_blocks.order",
      ["starts_at", { ascending: false }],
    ]);
    expect(chamadas).toContainEqual(["barber_schedule_blocks.range", [1000, 1999]]);
  });

  it("no teto de páginas devolve os mais novos em vez de falhar", async () => {
    const cheia = Array.from({ length: 1000 }, (_, i) => ({ id: `b${i}` }));
    respostas = {
      barber_schedule_blocks: Array.from({ length: 21 }, () => ({ data: cheia, error: null })),
    };
    expect(await listar({ data: { shopId: LOJA }, context })).toHaveLength(20_000);
  });

  it("remover sem efeito (a política recusou em silêncio) não diz que removeu", async () => {
    respostas = { barber_schedule_blocks: { data: [], error: null } };
    await expect(remover({ data: { id: PROF }, context })).rejects.toThrow("permissão");
    respostas = { barber_schedule_blocks: { data: [{ id: PROF }], error: null } };
    await expect(remover({ data: { id: PROF }, context })).resolves.toEqual({ ok: true });
  });
});

describe("servidor do bloqueio que repete", () => {
  const SERIE = { shopId: LOJA, professionalId: PROF, diaDaSemana: 1, valeDe: "2027-01-05" };
  beforeEach(() => rpc.mockReset());

  it("lança com o motivo como título e o detalhe aparado", async () => {
    rpc.mockResolvedValue({
      data: { ok: true, id: "s1", criadas: 52, marcados: { total: 0, atendimentos: [] } },
      error: null,
    });
    await criarSemanal({
      data: { ...SERIE, inicio: "12:00", fim: "13:00", motivo: "folga", detalhe: " fixa " },
      context,
    });
    expect(rpc).toHaveBeenCalledWith("brizu_criar_bloqueio_semanal", {
      _shop_id: LOJA,
      _professional_id: PROF,
      _dia_da_semana: 1,
      _vale_de: "2027-01-05",
      _vale_ate: undefined,
      _inicio: "12:00",
      _fim: "13:00",
      _titulo: "Folga",
      _detalhe: "fixa",
    });
  });

  it.each([
    ["SEM_PERMISSAO", /permissão/],
    ["SOMENTE_LEITURA", /modo de leitura/],
    ["JA_EXISTE", /já existe/],
    ["PERIODO", /Nenhuma data/],
    ["CODIGO_NOVO", /Não deu para bloquear/],
  ])("recusa %s vira frase", async (code, frase) => {
    rpc.mockResolvedValue({ data: { ok: false, code }, error: null });
    await expect(criarSemanal({ data: { ...SERIE, motivo: "folga" }, context })).rejects.toThrow(
      frase,
    );
  });

  it("marca do sistema no detalhe não chega ao banco", async () => {
    await expect(
      criarSemanal({ data: { ...SERIE, motivo: "folga", detalhe: "gcal:x" }, context }),
    ).rejects.toThrow(ERRO_TEXTO_RESERVADO);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("confere os marcados nas datas; falha sobe", async () => {
    const a = { id: "a1", starts_at: "2027-01-11T12:00:00Z", servico: null, profissional: "Bia" };
    rpc.mockResolvedValueOnce({
      data: { total: 1, atendimentos: [{ ...a, cliente: null }] },
      error: null,
    });
    expect(await conferirSemanal({ data: SERIE, context })).toEqual({
      total: 1,
      atendimentos: [{ ...a, cliente: "Cliente" }],
    });
    rpc.mockResolvedValueOnce({ data: null, error: new Error("falhou") });
    await expect(conferirSemanal({ data: SERIE, context })).rejects.toThrow("falhou");
  });

  it("encerrar o que não existe ou não é seu não diz que encerrou", async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, code: "NAO_ENCONTRADO" }, error: null });
    await expect(encerrar({ data: { serieId: PROF }, context })).rejects.toThrow("permissão");
    rpc.mockResolvedValueOnce({ data: { ok: true, removidas: 51 }, error: null });
    await expect(encerrar({ data: { serieId: PROF }, context })).resolves.toEqual({ ok: true });
  });
});

describe("o profissional bloqueia a própria agenda", () => {
  const bloquear = agendaV2.bloquearMinhaAgenda as unknown as Fn;
  const liberar = agendaV2.desbloquearMinhaAgenda as unknown as Fn;
  const PRO = "11111111-1111-4111-8111-111111111111";
  const data = {
    professionalId: PRO,
    startsAt: "2099-01-05T16:00:00.000Z",
    endsAt: "2099-01-05T18:00:00.000Z",
    motivo: "atestado",
  };
  const contexto = (resposta: unknown) => {
    const rpc = vi.fn(async (..._: unknown[]) => ({ data: resposta, error: null }));
    return { rpc, context: { supabase: { rpc }, userId: "conta-da-bia" } };
  };
  beforeEach(() => avisar.mockClear());

  it("grava pela rotina que confere o dono da agenda, e avisa a gestão com quem lançou", async () => {
    const { rpc, context } = contexto({
      ok: true,
      id: "b1",
      marcados: { total: 1, atendimentos: [{ id: "a1", starts_at: "x", cliente: null }] },
    });
    const r = await bloquear({ data, context });
    expect(rpc).toHaveBeenCalledWith("brizu_bloquear_minha_agenda", {
      _professional_id: PRO,
      _starts_at: data.startsAt,
      _ends_at: data.endsAt,
      _titulo: "Atestado",
      _detalhe: undefined,
    });
    expect(r).toMatchObject({ total: 1, atendimentos: [{ cliente: "Cliente" }] });
    await vi.waitFor(() => expect(avisar).toHaveBeenCalledExactlyOnceWith("b1", "conta-da-bia"));
  });

  it.each([
    ["SEM_PERMISSAO", /sua própria agenda/],
    ["SOMENTE_LEITURA", /modo de leitura/],
    ["JA_EXISTE", /já bloqueou esse período/],
    ["LIMITE", /limite de 100/],
    ["PERIODO", /já passou/],
  ])("recusa %s vira frase, e ninguém é avisado", async (code, frase) => {
    await expect(
      bloquear({ data, context: contexto({ ok: false, code }).context }),
    ).rejects.toThrow(frase);
    expect(avisar).not.toHaveBeenCalled();
  });

  it("marca do sistema no detalhe nem chega ao banco", async () => {
    const { rpc, context } = contexto(null);
    await expect(bloquear({ data: { ...data, detalhe: "gcal:abc" }, context })).rejects.toThrow(
      ERRO_TEXTO_RESERVADO,
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("remover o que não é dele diz que não removeu", async () => {
    const id = "22222222-2222-4222-8222-222222222222";
    await expect(
      liberar({ data: { id }, context: contexto({ ok: false, code: "NAO_ENCONTRADO" }).context }),
    ).rejects.toThrow(/não foi lançado por você/);
    await expect(
      liberar({ data: { id }, context: contexto({ ok: true }).context }),
    ).resolves.toEqual({ ok: true });
  });

  it("o resto de hoje: do quarto de hora até a meia-noite da loja, igual em dois toques seguidos", () => {
    const esperado = {
      startsAt: "2027-01-05T16:00:00.000Z",
      endsAt: "2027-01-06T04:00:00.000Z",
    };
    expect(restoDeHoje("America/Manaus", new Date("2027-01-05T16:07:00Z"))).toEqual(esperado);
    expect(restoDeHoje("America/Manaus", new Date("2027-01-05T16:07:09Z"))).toEqual(esperado);
    // 23:50 em Manaus já é outro dia em UTC: a meia-noite é a de lá
    expect(restoDeHoje("America/Manaus", new Date("2027-01-06T03:50:00Z"))).toEqual({
      startsAt: "2027-01-06T03:45:00.000Z",
      endsAt: "2027-01-06T04:00:00.000Z",
    });
  });
});
