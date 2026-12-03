import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Loader de /agendar/$shopSlug: dias fechados não confirmados (servidor diz
 * incerto, ou a leitura falha) viram diasFechadosIncertos=true e lista vazia;
 * nunca "nenhum dia fechado" confirmado.
 */

const buscarEstadoDiasFechados = vi.fn();
const getBarberCatalogProfile = vi.fn();

vi.mock("@/lib/dias-fechados.functions", () => ({ buscarEstadoDiasFechados }));
vi.mock("@/lib/barber-catalog.server", () => ({ getBarberCatalogProfile }));

const { Route } = await import("@/routes/agendar.$shopSlug");

type DadosLoader = { diasFechados: number[]; diasFechadosIncertos: boolean };
const rodarLoader = (slug: string) =>
  (Route.options.loader as (ctx: { params: { shopSlug: string } }) => Promise<DadosLoader>)({
    params: { shopSlug: slug },
  });

describe("loader do agendamento: dias fechados", () => {
  beforeEach(() => {
    buscarEstadoDiasFechados.mockReset();
    getBarberCatalogProfile.mockReset().mockResolvedValue(null);
  });

  it("dias confirmados: usa a lista e não avisa", async () => {
    buscarEstadoDiasFechados.mockResolvedValue({ dias: [0], incerto: false });
    const r = await rodarLoader("loja");
    expect(r.diasFechados).toEqual([0]);
    expect(r.diasFechadosIncertos).toBe(false);
  });

  it("servidor não confirmou (erro do banco): incerto, lista vazia", async () => {
    buscarEstadoDiasFechados.mockResolvedValue({ dias: [], incerto: true });
    const r = await rodarLoader("loja");
    expect(r.diasFechados).toEqual([]);
    expect(r.diasFechadosIncertos).toBe(true);
  });

  it("leitura rejeitada (rede): incerto, e a rota não quebra", async () => {
    buscarEstadoDiasFechados.mockRejectedValue(new TypeError("Failed to fetch"));
    const r = await rodarLoader("loja");
    expect(r.diasFechados).toEqual([]);
    expect(r.diasFechadosIncertos).toBe(true);
  });

  it("resposta em formato inesperado (lista antiga ou vazia): incerto, sem quebrar", async () => {
    for (const valor of [[0, 6], undefined, { dias: null, incerto: false }]) {
      buscarEstadoDiasFechados.mockResolvedValueOnce(valor);
      const r = await rodarLoader("loja");
      expect(r.diasFechados).toEqual([]);
      expect(r.diasFechadosIncertos).toBe(true);
    }
  });

  it("slug inválido: não consulta e não marca incerto", async () => {
    const r = await rodarLoader("Loja Inválida!!");
    expect(buscarEstadoDiasFechados).not.toHaveBeenCalled();
    expect(r.diasFechadosIncertos).toBe(false);
  });
});
