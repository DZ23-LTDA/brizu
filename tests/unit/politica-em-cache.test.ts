import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/loja/politica-publica.functions", () => ({ lerPoliticaPublica: vi.fn() }));
const { adiantarPolitica, politicaEmCache, _limparPoliticasEmCache } =
  await import("@/lib/loja/politica-em-cache");

const resposta = { politica: null, pedeSinal: true };
beforeEach(() => {
  _limparPoliticasEmCache();
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

describe("política em cache", () => {
  it("pedidos iguais dividem uma só leitura e a resposta fica guardada por 60 s", async () => {
    const ler = vi.fn(async () => resposta);
    const [a, b] = await Promise.all([adiantarPolitica("spa", ler), adiantarPolitica("spa", ler)]);
    expect(a).toBe(b);
    expect(ler).toHaveBeenCalledTimes(1);
    expect(politicaEmCache("spa")).toEqual(resposta);
    vi.setSystemTime(Date.now() + 61_000);
    expect(politicaEmCache("spa")).toBeUndefined();
    await adiantarPolitica("spa", ler);
    expect(ler).toHaveBeenCalledTimes(2);
  });

  it("erro nunca é guardado: o pedido seguinte tenta de novo", async () => {
    const ler = vi.fn().mockRejectedValueOnce(new Error("rede")).mockResolvedValueOnce(resposta);
    await expect(adiantarPolitica("spa", ler)).rejects.toThrow("rede");
    expect(politicaEmCache("spa")).toBeUndefined();
    await expect(adiantarPolitica("spa", ler)).resolves.toEqual(resposta);
    expect(ler).toHaveBeenCalledTimes(2);
  });

  it("estabelecimentos diferentes não se misturam", async () => {
    const ler = vi.fn(async ({ data }: { data: { slug: string } }) => ({
      politica: null,
      pedeSinal: data.slug === "a",
    }));
    expect((await adiantarPolitica("a", ler)).pedeSinal).toBe(true);
    expect((await adiantarPolitica("b", ler)).pedeSinal).toBe(false);
  });

  it("erro SÍNCRONO na leitura também não trava o estabelecimento", async () => {
    const quebra = vi.fn(() => {
      throw new Error("sincrono");
    });
    await expect(adiantarPolitica("spa", quebra as never)).rejects.toThrow("sincrono");
    const ok = vi.fn(async () => resposta);
    await expect(adiantarPolitica("spa", ok)).resolves.toEqual(resposta);
  });
});
