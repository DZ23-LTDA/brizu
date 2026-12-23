import { describe, expect, it, vi } from "vitest";
import { DIAS_NA_ETAPA_DE_DATA, enderecoDeAgendarComDia } from "@/lib/link-de-agendamento";
import { somarDias } from "@/lib/shop-clock";
import {
  chaveDoTemHorario,
  consultarPagina,
  criarCacheDoTemHorario,
  diaDaBuscaOuVazio,
  nomeDoDia,
  ordenarPelaPagina,
  textoDaEtiqueta,
  textoSemHorario,
  ultimoDiaDaBusca,
  VALIDADE_DO_CACHE_MS,
  type EstadoDaLoja,
  type FonteDoTemHorario,
} from "@/lib/loja/tem-horario-pagina";

// 2030-06-10 12:00 em Brasília: hoje = 2030-06-10, amanhã = 2030-06-11
const AGORA = new Date("2030-06-10T15:00:00Z");
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("chave e textos", () => {
  it("a chave é loja (minúsculas) + serviço normalizado + dia", () => {
    expect(chaveDoTemHorario(A.toUpperCase(), "  CORTE  %", "2030-06-10")).toBe(
      `${A}|corte|2030-06-10`,
    );
  });

  it("fala de hoje e amanhã e dá o dia curto nos outros", () => {
    expect(nomeDoDia("2030-06-10", AGORA)).toBe("hoje");
    expect(nomeDoDia("2030-06-11", AGORA)).toBe("amanhã");
    expect(nomeDoDia("2030-06-14", AGORA)).toMatch(/14\/06/);
    expect(textoDaEtiqueta("2030-06-10", "15:30", AGORA)).toBe("Próximo horário: hoje 15:30");
    expect(textoDaEtiqueta("2030-06-11", "09:00", AGORA)).toBe("Próximo horário: amanhã 09:00");
    expect(textoSemHorario("2030-06-10", AGORA)).toBe("Sem horário hoje");
    expect(textoSemHorario("2030-06-14", AGORA)).toBe("Sem horário neste dia");
  });

  it("o dia da URL só vale de hoje até o último dia da etapa de data (14 dias) e como data de verdade", () => {
    expect(diaDaBuscaOuVazio("2030-06-10", AGORA)).toBe("2030-06-10");
    expect(diaDaBuscaOuVazio("2030-06-23", AGORA)).toBe("2030-06-23"); // 14º dia
    expect(diaDaBuscaOuVazio("2030-06-24", AGORA)).toBe("");
    expect(diaDaBuscaOuVazio("2030-07-10", AGORA)).toBe("");
    expect(diaDaBuscaOuVazio("2030-06-09", AGORA)).toBe("");
    expect(diaDaBuscaOuVazio("2030-02-30", AGORA)).toBe("");
    expect(diaDaBuscaOuVazio("amanhã", AGORA)).toBe("");
    expect(diaDaBuscaOuVazio(undefined, AGORA)).toBe("");
  });
});

describe("a busca acompanha a etapa de data do /agendar", () => {
  it("o último dia da busca é o último dia que o /agendar oferece (mesma constante)", () => {
    expect(ultimoDiaDaBusca("2030-06-10")).toBe("2030-06-23");
    expect(DIAS_NA_ETAPA_DE_DATA).toBe(14);
    // todo dia que a busca aceita cabe no link da etiqueta: ela sempre pode levar ?data=
    for (let i = 0; i < DIAS_NA_ETAPA_DE_DATA; i++) {
      const dia = somarDias("2030-06-10", i);
      expect(diaDaBuscaOuVazio(dia, AGORA)).toBe(dia);
      expect(enderecoDeAgendarComDia("loja", dia, "2030-06-10")).toBe(`/agendar/loja?data=${dia}`);
    }
  });
});

describe("consultarPagina: uma consulta por página, cache pela mesma chave", () => {
  const resposta = (
    m: Record<string, { tem: boolean; primeiro: string | null; incerto?: boolean }>,
  ) => new Map(Object.entries(m));

  it("consulta todas as lojas de uma vez, sem repetir ids, e guarda no cache", async () => {
    const fonte = vi.fn<FonteDoTemHorario>(async () =>
      resposta({ [A]: { tem: true, primeiro: "15:30" }, [B]: { tem: false, primeiro: null } }),
    );
    const cache = criarCacheDoTemHorario();
    const r = await consultarPagina(
      fonte,
      cache,
      { shopIds: [A, B.toUpperCase(), A], servico: "corte", dia: "2030-06-10" },
      () => 1_000,
    );
    expect(fonte).toHaveBeenCalledTimes(1);
    expect(fonte.mock.calls[0]![0]).toEqual({
      shopIds: [A, B],
      servico: "corte",
      dia: "2030-06-10",
    });
    expect(r.get(A)).toEqual({ fase: "pronto", tem: true, primeiro: "15:30" });
    expect(r.get(B)).toEqual({ fase: "pronto", tem: false, primeiro: null });
    // mesma chave, dentro da validade: nada de nova consulta
    await consultarPagina(
      fonte,
      cache,
      { shopIds: [A, B], servico: "CORTE", dia: "2030-06-10" },
      () => 1_000 + VALIDADE_DO_CACHE_MS,
    );
    expect(fonte).toHaveBeenCalledTimes(1);
    // vencido: consulta de novo
    await consultarPagina(
      fonte,
      cache,
      { shopIds: [A, B], servico: "corte", dia: "2030-06-10" },
      () => 1_000 + VALIDADE_DO_CACHE_MS + 1,
    );
    expect(fonte).toHaveBeenCalledTimes(2);
  });

  it("falha da consulta vira 'falha', nunca 'sem horário'", async () => {
    const fonte = vi.fn<FonteDoTemHorario>(async () => {
      throw new Error("rate_limit_exceeded");
    });
    const r = await consultarPagina(fonte, criarCacheDoTemHorario(), {
      shopIds: [A],
      servico: "corte",
      dia: "2030-06-10",
    });
    expect(r.get(A)).toEqual({ fase: "falha" });
  });

  it("resposta marcada como incerta pelo servidor é falha e não entra no cache", async () => {
    const fonte = vi.fn<FonteDoTemHorario>(async () =>
      resposta({ [A]: { tem: false, primeiro: null, incerto: true } }),
    );
    const cache = criarCacheDoTemHorario();
    const r = await consultarPagina(fonte, cache, {
      shopIds: [A],
      servico: "corte",
      dia: "2030-06-10",
    });
    expect(r.get(A)).toEqual({ fase: "falha" });
    expect(cache.size).toBe(0);
  });

  it("resposta VENCIDA não reaparece como atual quando a renovação falha, vem incerta ou incompleta", async () => {
    const pedido = { shopIds: [A], servico: "corte", dia: "2030-06-10" };
    for (const renovacao of [
      (async () => {
        throw new Error("rate_limit_exceeded");
      }) as FonteDoTemHorario,
      (async () =>
        resposta({ [A]: { tem: false, primeiro: null, incerto: true } })) as FonteDoTemHorario,
      (async () => resposta({})) as FonteDoTemHorario,
    ]) {
      const cache = criarCacheDoTemHorario();
      const boa: FonteDoTemHorario = async () =>
        resposta({ [A]: { tem: true, primeiro: "15:30" } });
      await consultarPagina(boa, cache, pedido, () => 1_000);
      const depois = await consultarPagina(
        renovacao,
        cache,
        pedido,
        () => 1_000 + VALIDADE_DO_CACHE_MS + 1,
      );
      expect(depois.get(A)).toEqual({ fase: "falha" });
    }
  });

  it("loja que não voltou na resposta é falha (resposta incompleta não é 'sem horário')", async () => {
    const fonte: FonteDoTemHorario = async () =>
      resposta({ [A]: { tem: true, primeiro: "10:00" } });
    const r = await consultarPagina(fonte, criarCacheDoTemHorario(), {
      shopIds: [A, B],
      servico: "corte",
      dia: "2030-06-10",
    });
    expect(r.get(A)?.fase).toBe("pronto");
    expect(r.get(B)).toEqual({ fase: "falha" });
  });

  it("duas consultas da mesma chave voltando fora de ordem: a mais velha não sobrescreve a nova", async () => {
    const cache = criarCacheDoTemHorario();
    const pedido = { shopIds: [A], servico: "corte", dia: "2030-06-10" };
    let liberarVelha!: (m: Map<string, { tem: boolean; primeiro: string | null }>) => void;
    const velha = new Promise<Map<string, { tem: boolean; primeiro: string | null }>>((ok) => {
      liberarVelha = ok;
    });
    const fonteVelha: FonteDoTemHorario = () => velha;
    const fonteNova: FonteDoTemHorario = async () =>
      resposta({ [A]: { tem: true, primeiro: "09:00" } });
    const pVelha = consultarPagina(fonteVelha, cache, pedido, () => 1_000);
    // a nova sai DEPOIS (instante maior) e volta primeiro
    await consultarPagina(fonteNova, cache, pedido, () => 2_000);
    liberarVelha(resposta({ [A]: { tem: false, primeiro: null } }));
    await pVelha;
    const r = await consultarPagina(fonteNova, cache, pedido, () => 2_500);
    expect(r.get(A)).toEqual({ fase: "pronto", tem: true, primeiro: "09:00" });
  });

  it("mesma chave emitida no MESMO milissegundo: vale a ordem de emissão, não o relógio", async () => {
    const cache = criarCacheDoTemHorario();
    const pedido = { shopIds: [A], servico: "corte", dia: "2030-06-10" };
    let liberarVelha!: (m: Map<string, { tem: boolean; primeiro: string | null }>) => void;
    const velha = new Promise<Map<string, { tem: boolean; primeiro: string | null }>>((ok) => {
      liberarVelha = ok;
    });
    const parada = () => 5_000; // o relógio não distingue as duas emissões
    const pVelha = consultarPagina(() => velha, cache, pedido, parada);
    await consultarPagina(
      async () => resposta({ [A]: { tem: true, primeiro: "09:00" } }),
      cache,
      pedido,
      parada,
    );
    liberarVelha(resposta({ [A]: { tem: false, primeiro: null } }));
    await pVelha;
    const r = await consultarPagina(async () => resposta({}), cache, pedido, parada);
    expect(r.get(A)).toEqual({ fase: "pronto", tem: true, primeiro: "09:00" });
  });

  it("o relógio avança DURANTE a espera: o que venceu nesse meio-tempo volta como falha", async () => {
    const cache = criarCacheDoTemHorario();
    let agora = 1_000;
    await consultarPagina(
      async () => resposta({ [A]: { tem: true, primeiro: "10:00" } }),
      cache,
      { shopIds: [A], servico: "corte", dia: "2030-06-10" },
      () => agora,
    );
    agora = 1_000 + VALIDADE_DO_CACHE_MS - 1; // A ainda vale; B não está no cache
    const r = await consultarPagina(
      async () => {
        agora += 5; // a fonte demora: A vence antes de a resposta voltar
        return resposta({ [B]: { tem: false, primeiro: null } });
      },
      cache,
      { shopIds: [A, B], servico: "corte", dia: "2030-06-10" },
      () => agora,
    );
    expect(r.get(B)).toEqual({ fase: "pronto", tem: false, primeiro: null });
    expect(r.get(A)).toEqual({ fase: "falha" });
  });

  it("acima de 24 lojas, 'Tentar de novo' avança para as excedentes (o cache vale antes do corte)", async () => {
    const ids = Array.from(
      { length: 30 },
      (_, i) => `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`,
    );
    const cache = criarCacheDoTemHorario();
    const fonte = vi.fn<FonteDoTemHorario>(
      async (p) => new Map(p.shopIds.map((id) => [id, { tem: true, primeiro: "10:00" }])),
    );
    const pedido = { shopIds: ids, servico: "corte", dia: "2030-06-10" };
    const primeira = await consultarPagina(fonte, cache, pedido, () => 1_000);
    expect(fonte.mock.calls[0]![0].shopIds).toEqual(ids.slice(0, 24));
    expect(primeira.get(ids[29]!)).toEqual({ fase: "falha" });
    const segunda = await consultarPagina(fonte, cache, pedido, () => 1_001);
    // só as seis que faltavam, não as mesmas 24 de novo
    expect(fonte.mock.calls[1]![0].shopIds).toEqual(ids.slice(24));
    expect([...segunda.values()].every((e) => e.fase === "pronto")).toBe(true);
  });

  it("não passa de 24 lojas no pedido", async () => {
    const ids = Array.from(
      { length: 30 },
      (_, i) => `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`,
    );
    const fonte = vi.fn<FonteDoTemHorario>(async () => new Map());
    await consultarPagina(fonte, criarCacheDoTemHorario(), {
      shopIds: ids,
      servico: "corte",
      dia: "2030-06-10",
    });
    expect(fonte.mock.calls[0]![0].shopIds).toHaveLength(24);
    // as que ficaram de fora do pedido voltam como falha (não consultadas), nunca sem estado
    const r = await consultarPagina(fonte, criarCacheDoTemHorario(), {
      shopIds: ids,
      servico: "corte",
      dia: "2030-06-10",
    });
    expect(r.size).toBe(30);
    expect(r.get(ids[29]!)).toEqual({ fase: "falha" });
  });
});

describe("ordenarPelaPagina", () => {
  const itens = [{ id: A }, { id: B }, { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }];
  const idDe = (i: { id: string }) => i.id;
  const pronto = (tem: boolean): EstadoDaLoja => ({
    fase: "pronto",
    tem,
    primeiro: tem ? "10:00" : null,
  });

  it("quem tem horário primeiro, o resto na ordem original", () => {
    const estados = new Map<string, EstadoDaLoja>([
      [A, pronto(false)],
      [B, pronto(true)],
      ["cccccccc-cccc-4ccc-8ccc-cccccccccccc", pronto(true)],
    ]);
    expect(ordenarPelaPagina(itens, idDe, estados).map(idDe)).toEqual([
      B,
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      A,
    ]);
  });

  it("não reordena enquanto carrega nem com alguma falha (a lista não pula)", () => {
    const parcial = new Map<string, EstadoDaLoja>([
      [A, pronto(false)],
      [B, { fase: "falha" }],
      ["cccccccc-cccc-4ccc-8ccc-cccccccccccc", pronto(true)],
    ]);
    expect(ordenarPelaPagina(itens, idDe, parcial)).toBe(itens);
    expect(ordenarPelaPagina(itens, idDe, new Map())).toBe(itens);
  });
});
