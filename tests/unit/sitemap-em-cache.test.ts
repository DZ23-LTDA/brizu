import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  criarCacheDeLeitura,
  LEITURA_ABANDONADA_MS,
  PAUSA_APOS_FALHA_MS,
} from "@/lib/comum/cache-de-leitura";
import {
  criarRespostaDoSitemap,
  ESPERA_DO_SITEMAP_MS,
  type SitemapMontado,
} from "@/lib/conteudo/sitemap-do-site.server";

/* O /sitemap.xml em memória: relógio fixo e montagem de mentira. */

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

const HORA = 60 * 60 * 1000;
const arquivo = (nome: string, degradado = false): SitemapMontado => ({
  xml: `<urlset>${nome}</urlset>`,
  degradado,
});

function montarCenario() {
  let relogio = 1_000_000;
  const montar = vi.fn<() => Promise<SitemapMontado>>();
  const responder = criarRespostaDoSitemap({ montar, agora: () => relogio });
  const pedir = async () => {
    const r = await responder();
    return { status: r.status, corpo: await r.text(), cache: r.headers.get("cache-control") };
  };
  return { montar, pedir, avancar: (ms: number) => (relogio += ms) };
}

describe("sitemap em cache", () => {
  let registro: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    registro = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    registro.mockRestore();
  });

  it("pedidos juntos dão uma montagem só", async () => {
    const { montar, pedir } = montarCenario();
    montar.mockResolvedValue(arquivo("A"));
    const respostas = await Promise.all([pedir(), pedir(), pedir()]);
    for (const r of respostas) {
      expect(r).toEqual({ status: 200, corpo: arquivo("A").xml, cache: "public, max-age=3600" });
    }
    expect(montar).toHaveBeenCalledTimes(1);
  });

  it("vale 1 hora, e o max-age é só o que resta dela", async () => {
    const { montar, pedir, avancar } = montarCenario();
    montar.mockResolvedValueOnce(arquivo("A"));
    await pedir();
    avancar(HORA - 60_000);
    expect(await pedir()).toMatchObject({ corpo: arquivo("A").xml, cache: "public, max-age=60" });
    expect(montar).toHaveBeenCalledTimes(1);
  });

  it("vencido com o banco no ar: o pedido espera o arquivo novo, não recebe o velho", async () => {
    const { montar, pedir, avancar } = montarCenario();
    montar.mockResolvedValueOnce(arquivo("A"));
    await pedir();
    avancar(HORA);
    montar.mockResolvedValueOnce(arquivo("B"));
    const juntos = await Promise.all([pedir(), pedir()]);
    expect(juntos.map((r) => r.corpo)).toEqual([arquivo("B").xml, arquivo("B").xml]);
    expect(juntos[0]!.cache).toBe("public, max-age=3600");
    expect(montar).toHaveBeenCalledTimes(2);
  });

  it("banco falhando: serve o último bom com max-age curto, registra e espera 30 s para tentar", async () => {
    const { montar, pedir, avancar } = montarCenario();
    montar.mockResolvedValueOnce(arquivo("A"));
    await pedir();
    avancar(HORA);
    montar.mockRejectedValue(new Error("banco fora"));
    const reserva = { status: 200, corpo: arquivo("A").xml, cache: "public, max-age=300" };
    expect(await pedir()).toEqual(reserva);
    expect(registro).toHaveBeenCalledTimes(1);
    expect(registro).toHaveBeenCalledWith("[sitemap] lojas, cidades ou posts não carregaram", {
      erro: "banco fora",
    });
    // na pausa: nenhuma tentativa nem registro novo, por mais visitas que cheguem
    avancar(PAUSA_APOS_FALHA_MS - 1);
    for (let i = 0; i < 5; i++) expect(await pedir()).toEqual(reserva);
    expect(montar).toHaveBeenCalledTimes(2);
    expect(registro).toHaveBeenCalledTimes(1);
    avancar(1);
    await pedir();
    expect(montar).toHaveBeenCalledTimes(3);
    // o banco volta: o arquivo novo entra
    avancar(PAUSA_APOS_FALHA_MS);
    montar.mockResolvedValueOnce(arquivo("B"));
    expect(await pedir()).toMatchObject({ corpo: arquivo("B").xml, cache: "public, max-age=3600" });
  });

  it("o último bom vale até 24 horas; depois, 503", async () => {
    const { montar, pedir, avancar } = montarCenario();
    montar.mockResolvedValueOnce(arquivo("A"));
    await pedir();
    montar.mockRejectedValue(new Error("banco fora"));
    avancar(24 * HORA - 1);
    expect((await pedir()).status).toBe(200);
    // ainda na pausa da falha de agora há pouco
    avancar(1);
    expect((await pedir()).status).toBe(503);
  });

  it("sem último bom: 503 sem cache, com Retry-After, e uma tentativa a cada 30 s", async () => {
    const montar = vi.fn<() => Promise<SitemapMontado>>().mockRejectedValue(new Error("fora"));
    let relogio = 1_000_000;
    const responder = criarRespostaDoSitemap({ montar, agora: () => relogio });
    const r = await responder();
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("retry-after")).toBe("300");
    expect(await r.text()).toBe("Sitemap temporariamente indisponível.");
    expect((await responder()).status).toBe(503);
    expect(montar).toHaveBeenCalledTimes(1);
    relogio += PAUSA_APOS_FALHA_MS;
    montar.mockResolvedValueOnce(arquivo("A"));
    expect((await responder()).status).toBe(200);
  });

  it("degradado: vale 5 minutos e não vira o último bom", async () => {
    const { montar, pedir, avancar } = montarCenario();
    montar.mockResolvedValueOnce(arquivo("A"));
    await pedir();
    avancar(HORA);
    montar.mockResolvedValueOnce(arquivo("sem uma loja", true));
    const incompleto = { status: 200, corpo: arquivo("sem uma loja").xml };
    expect(await pedir()).toEqual({ ...incompleto, cache: "public, max-age=300" });
    avancar(299_000);
    expect(await pedir()).toEqual({ ...incompleto, cache: "public, max-age=1" });
    expect(montar).toHaveBeenCalledTimes(2);
    // vencido o incompleto e com o banco fora: volta o completo, não o incompleto
    avancar(1000);
    montar.mockRejectedValueOnce(new Error("fora"));
    expect(await pedir()).toMatchObject({ corpo: arquivo("A").xml, cache: "public, max-age=300" });
  });

  it("só o degradado e depois o banco fora: 503 (o incompleto nunca é reserva)", async () => {
    const { montar, pedir, avancar } = montarCenario();
    montar.mockResolvedValueOnce(arquivo("incompleto", true));
    expect((await pedir()).status).toBe(200);
    avancar(300_000);
    montar.mockRejectedValueOnce(new Error("fora"));
    expect((await pedir()).status).toBe(503);
  });

  it("montagem lenta: passada a espera sai o último bom, e a nova serve o próximo pedido", async () => {
    const { montar, pedir, avancar } = montarCenario();
    montar.mockResolvedValueOnce(arquivo("A"));
    await pedir();
    avancar(HORA);
    vi.useFakeTimers();
    let soltar!: (v: SitemapMontado) => void;
    montar.mockReturnValueOnce(new Promise((r) => (soltar = r)));
    const juntos = [pedir(), pedir()];
    await vi.advanceTimersByTimeAsync(ESPERA_DO_SITEMAP_MS);
    const reserva = { status: 200, corpo: arquivo("A").xml, cache: "public, max-age=300" };
    expect(await Promise.all(juntos)).toEqual([reserva, reserva]);
    // quem chega depois não espera de novo pela mesma montagem (nenhum tempo passa aqui)
    expect(await pedir()).toEqual(reserva);
    expect(registro).toHaveBeenCalledTimes(1);
    expect(registro).toHaveBeenCalledWith("[sitemap] montagem lenta", {
      esperaMs: ESPERA_DO_SITEMAP_MS,
    });
    soltar(arquivo("B"));
    await vi.advanceTimersByTimeAsync(0);
    expect(await pedir()).toMatchObject({ corpo: arquivo("B").xml });
    expect(montar).toHaveBeenCalledTimes(2);
  });

  it("montagem pendurada: depois de 2 minutos outra começa", async () => {
    const { montar, pedir, avancar } = montarCenario();
    montar.mockResolvedValueOnce(arquivo("A"));
    await pedir();
    avancar(HORA);
    vi.useFakeTimers();
    montar.mockReturnValueOnce(new Promise(() => undefined));
    const pedido = pedir();
    await vi.advanceTimersByTimeAsync(ESPERA_DO_SITEMAP_MS);
    await pedido;
    avancar(LEITURA_ABANDONADA_MS - 1);
    expect((await pedir()).corpo).toBe(arquivo("A").xml);
    expect(montar).toHaveBeenCalledTimes(2);
    avancar(1);
    montar.mockResolvedValueOnce(arquivo("B"));
    expect((await pedir()).corpo).toBe(arquivo("B").xml);
    expect(montar).toHaveBeenCalledTimes(3);
  });

  it("leitura abandonada que termina depois não apaga a pausa da falha mais nova", async () => {
    let relogio = 0;
    let soltar!: (v: string) => void;
    const ler = vi
      .fn<() => Promise<string>>()
      .mockReturnValueOnce(new Promise((r) => (soltar = r)))
      .mockRejectedValue(new Error("fora"));
    const cache = criarCacheDeLeitura<string>({
      ler,
      agora: () => relogio,
      avisarFalha: vi.fn(),
      aoVencer: "esperar",
      esperaMs: 1000,
      erroDeDemora: () => new Error("lenta"),
      // parcial que não vale nada: a leitura velha termina bem e não deixa o que servir
      parcial: () => true,
      parcialValeMs: 0,
    });
    vi.useFakeTimers();
    const lenta = expect(cache.obter()).rejects.toThrow("lenta");
    await vi.advanceTimersByTimeAsync(1000);
    await lenta;
    relogio += LEITURA_ABANDONADA_MS;
    await expect(cache.obter()).rejects.toThrow("fora");
    soltar("velha");
    await vi.advanceTimersByTimeAsync(0);
    relogio += PAUSA_APOS_FALHA_MS - 1;
    await expect(cache.obter()).rejects.toThrow("fora");
    expect(ler).toHaveBeenCalledTimes(2);
    relogio += 1;
    await expect(cache.obter()).rejects.toThrow("fora");
    expect(ler).toHaveBeenCalledTimes(3);
  });

  it("dois caches não se misturam (cada um guarda uma coisa só, sem chave vinda do pedido)", async () => {
    const criar = (nome: string) =>
      criarCacheDeLeitura<string>({
        ler: async () => nome,
        agora: () => 0,
        avisarFalha: vi.fn(),
        aoVencer: "esperar",
        esperaMs: 1000,
        erroDeDemora: () => new Error("lenta"),
      });
    const [a, b] = [criar("a"), criar("b")];
    expect((await a.obter()).valor).toBe("a");
    expect((await b.obter()).valor).toBe("b");
    expect((await a.obter()).valor).toBe("a");
    expect(criarRespostaDoSitemap({ montar: vi.fn(), agora: () => 0 })).toHaveLength(0);
  });
});
