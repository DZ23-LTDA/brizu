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
  ERRO_TEXTO_RESERVADO,
  type FormularioDoBloqueio,
  erroDoTexto,
  periodoDoBloqueio,
  quandoComeca,
  rotuloDoPeriodo,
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
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const agendaV2 = await import("@/lib/agenda-v2.functions");
type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const criar = agendaV2.createScheduleBlock as unknown as Fn;
const conferir = agendaV2.atendimentosNoBloqueio as unknown as Fn;
const listar = agendaV2.listScheduleBlocks as unknown as Fn;
const remover = agendaV2.deleteScheduleBlock as unknown as Fn;

const AGORA = new Date("2026-12-24T15:00:00Z");
const FORM: FormularioDoBloqueio = {
  motivo: "ferias",
  qual: "",
  detalhe: "",
  profissionalId: "",
  quando: "varios_dias",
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

describe("textos do bloqueio", () => {
  it("'outro' exige o motivo; o detalhe não pode imitar a marca do sistema", () => {
    expect(erroDoTexto("outro", "  ", "")).toBe(ERRO_MOTIVO);
    expect(erroDoTexto("outro", "Curso", "")).toBeNull();
    for (const t of ["gcal:abc", " GCAL : x", "feriado_nacional:2027-01-01", "feriado:x"]) {
      expect(textoReservado(t)).toBe(true);
      expect(erroDoTexto("folga", "", t)).toBe(ERRO_TEXTO_RESERVADO);
    }
    expect(erroDoTexto("folga", "", "feriado prolongado na cidade")).toBeNull();
  });

  it("rótulo do período em cada formato", () => {
    const r = rotuloDoPeriodo;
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

describe("bloqueio na grade do dia", () => {
  const ALTURA = 13 * 96; // 9h às 22h
  const ferias = { starts_at: "2027-01-05T03:00:00Z", ends_at: "2027-01-20T03:00:00Z" };

  it("no meio das férias ocupa o dia inteiro da grade, e só ele", () => {
    for (const dia of ["2027-01-05", "2027-01-12", "2027-01-19"]) {
      expect(faixaDoBloqueio(ferias, dia, 9, ALTURA)).toEqual({ top: 0, height: ALTURA });
    }
  });

  it("na véspera e no dia da volta não desenha nada", () => {
    expect(faixaDoBloqueio(ferias, "2027-01-04", 9, ALTURA)).toBeNull();
    expect(faixaDoBloqueio(ferias, "2027-01-20", 9, ALTURA)).toBeNull();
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
    expect(faixaDoBloqueio(almoco, "2027-01-05", 9, ALTURA)).toEqual({ top: 3 * 96, height: 96 });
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
    for (const m of ["select", "eq", "in", "gt", "lt", "order", "limit", "range", "insert"]) {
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
const context = { supabase, userId: "u1" };
const PERIODO = {
  shopId: LOJA,
  startsAt: "2027-01-05T03:00:00.000Z",
  endsAt: "2027-01-20T03:00:00.000Z",
};
const gravado = () => chamadas.find(([n]) => n === "barber_schedule_blocks.insert")?.[1][0];

describe("servidor do bloqueio", () => {
  beforeEach(() => {
    chamadas = [];
    respostas = {};
  });

  it("grava UMA linha para 15 dias, com o motivo como título", async () => {
    respostas = { professionals: { data: { id: PROF }, error: null } };
    await criar({
      data: { ...PERIODO, professionalId: PROF, motivo: "ferias", detalhe: " viagem " },
      context,
    });
    expect(gravado()).toEqual({
      shop_id: LOJA,
      professional_id: PROF,
      starts_at: PERIODO.startsAt,
      ends_at: PERIODO.endsAt,
      title: "Férias",
      reason: "viagem",
    });
    expect(chamadas).toContainEqual(["professionals.eq", ["shop_id", LOJA]]);
  });

  it("profissional de outra loja não entra", async () => {
    respostas = { professionals: { data: null, error: null } };
    await expect(
      criar({ data: { ...PERIODO, professionalId: PROF, motivo: "folga" }, context }),
    ).rejects.toThrow("não é desta loja");
    expect(gravado()).toBeUndefined();
  });

  it.each([
    [{ motivo: "folga", detalhe: "gcal:evento" }, ERRO_TEXTO_RESERVADO],
    [{ motivo: "outro", qual: " " }, ERRO_MOTIVO],
    [{ motivo: "folga", endsAt: PERIODO.startsAt }, ERRO_HORA_FINAL],
    [{ motivo: "folga", endsAt: "2028-03-01T03:00:00.000Z" }, ERRO_DURACAO],
  ])("recusa também no servidor: %o", async (parte, erro) => {
    await expect(criar({ data: { ...PERIODO, ...parte }, context })).rejects.toThrow(erro);
    expect(gravado()).toBeUndefined();
  });

  it("recusa do banco (papel sem permissão) sobe para a tela traduzir", async () => {
    const erro = { code: "42501", message: "row-level security" };
    respostas = { barber_schedule_blocks: { data: null, error: erro } };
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
