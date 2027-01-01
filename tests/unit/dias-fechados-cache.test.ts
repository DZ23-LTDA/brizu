import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _limparCacheDiasFechados,
  resolverDiasFechadosComEstado,
  type ConsultaDiasFechados,
  type ResultadoConsulta,
} from "@/lib/agenda/expediente/dias-fechados.functions";

/** Estes testes olham só a lista de dias; o estado incerto é coberto em
 * tests/unit/dias-fechados-incerto.test.ts. */
const resolverDiasFechados = async (
  slug: string,
  consultar: ConsultaDiasFechados,
  maxMs?: number,
): Promise<number[]> => (await resolverDiasFechadosComEstado(slug, consultar, maxMs)).dias;

/** Consulta controlada pelo teste: cada chamada fica pendente até ser resolvida. */
function consultaManual() {
  const chamadas: Array<{
    sinal: AbortSignal;
    resolver: (r: ResultadoConsulta) => void;
    rejeitar: (e: unknown) => void;
  }> = [];
  const consultar: ConsultaDiasFechados = (_slug, sinal) =>
    new Promise((resolver, rejeitar) => chamadas.push({ sinal, resolver, rejeitar }));
  return { consultar, chamadas };
}

describe("dias fechados: cache, tempo limite e corrida", () => {
  beforeEach(() => {
    _limparCacheDiasFechados();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("pedidos simultâneos da mesma loja fazem uma consulta só", async () => {
    const { consultar, chamadas } = consultaManual();
    const a = resolverDiasFechados("loja", consultar);
    const b = resolverDiasFechados("loja", consultar);
    expect(chamadas).toHaveLength(1);
    chamadas[0].resolver({ dias: [0], validadeMs: 60_000 });
    expect(await a).toEqual([0]);
    expect(await b).toEqual([0]);
    // Depois, vem do cache sem consultar de novo.
    expect(await resolverDiasFechados("loja", consultar)).toEqual([0]);
    expect(chamadas).toHaveLength(1);
  });

  it("tempo esgotado cancela a consulta e devolve nada a bloquear", async () => {
    const { consultar, chamadas } = consultaManual();
    const p = resolverDiasFechados("loja", consultar, 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await p).toEqual([]);
    expect(chamadas[0].sinal.aborted).toBe(true);
  });

  it("consulta antiga que termina tarde NÃO sobrescreve a resposta nova", async () => {
    const { consultar, chamadas } = consultaManual();
    const antiga = resolverDiasFechados("loja", consultar, 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    await antiga;
    // Uma consulta nova (o tempo esgotado não fica guardado) acha domingo fechado.
    const nova = resolverDiasFechados("loja", consultar, 5_000);
    chamadas[1].resolver({ dias: [0], validadeMs: 60_000 });
    expect(await nova).toEqual([0]);
    // A antiga responde agora com dados velhos: ignorada.
    chamadas[0].resolver({ dias: [], validadeMs: 60_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(await resolverDiasFechados("loja", consultar)).toEqual([0]);
    expect(chamadas).toHaveLength(2);
  });

  it("falha de leitura não fica guardada: o pedido seguinte tenta de novo e recupera", async () => {
    const { consultar, chamadas } = consultaManual();
    const p = resolverDiasFechados("loja", consultar);
    chamadas[0].rejeitar(new Error("banco fora"));
    expect(await p).toEqual([]);
    // Não afirma "tudo aberto" para os próximos: consulta de novo.
    const q = resolverDiasFechados("loja", consultar);
    expect(chamadas).toHaveLength(2);
    chamadas[1].resolver({ dias: [0], validadeMs: 60_000 });
    expect(await q).toEqual([0]);
  });

  it("tempo esgotado também não fica guardado", async () => {
    const { consultar, chamadas } = consultaManual();
    const p = resolverDiasFechados("loja", consultar, 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await p).toEqual([]);
    void resolverDiasFechados("loja", consultar, 5_000);
    expect(chamadas).toHaveLength(2);
  });

  it("loja inexistente (resposta válida) fica guardada por 30 s", async () => {
    const { consultar, chamadas } = consultaManual();
    const p = resolverDiasFechados("nao-existe", consultar);
    chamadas[0].resolver({ dias: [], validadeMs: 30_000 });
    expect(await p).toEqual([]);
    await resolverDiasFechados("nao-existe", consultar);
    expect(chamadas).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_001);
    void resolverDiasFechados("nao-existe", consultar);
    expect(chamadas).toHaveLength(2);
  });

  it("limite por IP estourado (null) não grava cache", async () => {
    const { consultar, chamadas } = consultaManual();
    const p = resolverDiasFechados("loja", consultar);
    chamadas[0].resolver(null);
    expect(await p).toEqual([]);
    void resolverDiasFechados("loja", consultar);
    expect(chamadas).toHaveLength(2);
  });

  it("no teto de consultas pendentes, nem começa outra (sem acumular trabalho)", async () => {
    const { consultar, chamadas } = consultaManual();
    for (let i = 0; i < 50; i++) void resolverDiasFechados(`loja-${i}`, consultar, 5_000);
    expect(chamadas).toHaveLength(50);
    expect(await resolverDiasFechados("mais-uma", consultar, 5_000)).toEqual([]);
    expect(chamadas).toHaveLength(50);
    // Canceladas pelo tempo mas ainda sem terminar: continuam contando.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await resolverDiasFechados("outra", consultar, 5_000)).toEqual([]);
    expect(chamadas).toHaveLength(50);
    // Quando terminam de verdade, a vaga volta.
    chamadas.forEach((c) => c.resolver(null));
    await vi.advanceTimersByTimeAsync(0);
    void resolverDiasFechados("agora-sim", consultar, 5_000);
    expect(chamadas).toHaveLength(51);
  });

  it("consultas que ignoram o cancelamento não travam o teto para sempre", async () => {
    const { consultar, chamadas } = consultaManual();
    // 50 consultas presas que nunca terminam, nem depois do abort
    for (let i = 0; i < 50; i++) void resolverDiasFechadosComEstado(`presa-${i}`, consultar, 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await resolverDiasFechadosComEstado("bloqueada", consultar, 5_000)).incerto).toBe(true);
    expect(chamadas).toHaveLength(50);
    // Passado o prazo da vaga após o abort, uma leitura saudável volta a ser confirmada.
    await vi.advanceTimersByTimeAsync(30_000);
    const saudavel = resolverDiasFechadosComEstado("saudavel", consultar, 5_000);
    expect(chamadas).toHaveLength(51);
    chamadas[50].resolver({ dias: [0], validadeMs: 60_000 });
    expect(await saudavel).toEqual({ dias: [0], incerto: false });
  });

  it("200 consultas presas para sempre não desligam o recurso até reiniciar", async () => {
    const { consultar, chamadas } = consultaManual();
    // 6 lotes de 50 (teto de pendentes), todos presos para sempre. Sem o prazo das
    // vivas, o 5º lote já seria recusado (200 vivas) e nada voltaria até reiniciar.
    for (let lote = 0; lote < 6; lote++) {
      for (let i = 0; i < 50; i++)
        void resolverDiasFechadosComEstado(`p${lote}-${i}`, consultar, 5_000);
      await vi.advanceTimersByTimeAsync(35_000); // abort + prazo da vaga
    }
    expect(chamadas).toHaveLength(300);
    const saudavel = resolverDiasFechadosComEstado("volta", consultar, 5_000);
    expect(chamadas).toHaveLength(301);
    chamadas[300].resolver({ dias: [6], validadeMs: 60_000 });
    expect(await saudavel).toEqual({ dias: [6], incerto: false });
  });
});
