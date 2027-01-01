/** Aviso de parada ao cliente (3469): leitura pública guardada por um minuto, com limite, e que nunca derruba a página. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), loja: vi.fn(), limite: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: m.rpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: m.loja }) }) }),
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => new Request("https://x.test"),
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: m.limite,
  getClientIp: () => "ip",
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const PARADA = {
  id: "p",
  titulo: "Parada",
  texto: "Volta logo",
  comeca_em: "2026-12-29T01:00:00Z",
  termina_em: "2026-12-29T02:00:00Z",
};
let ler: (slug: string | null) => Promise<unknown>;

beforeEach(async () => {
  vi.resetModules();
  m.rpc.mockReset().mockResolvedValue({ data: [PARADA], error: null });
  m.loja
    .mockReset()
    .mockResolvedValue({ data: { id: "loja", timezone: "America/Manaus" }, error: null });
  m.limite.mockReset().mockResolvedValue({ allowed: true });
  ler = (await import("@/lib/loja/comunicado-ao-cliente.server")).lerAvisoAoCliente;
});

describe("aviso ao cliente", () => {
  it("devolve a parada com o relógio do estabelecimento, e a segunda leitura não vai ao banco", async () => {
    await expect(ler("salao")).resolves.toEqual({ fuso: "America/Manaus", paradas: [PARADA] });
    await ler("salao");
    expect(m.rpc).toHaveBeenCalledTimes(1);
  });
  it("sem estabelecimento, pergunta só pela que vale para todos", async () => {
    await expect(ler(null)).resolves.toEqual({ fuso: null, paradas: [PARADA] });
    expect(m.rpc).toHaveBeenCalledWith("brizu_comunicados_ao_cliente", { _shop_id: undefined });
  });
  it("endereço que não existe não vira a pergunta de todos", async () => {
    m.loja.mockResolvedValue({ data: null, error: null });
    await expect(ler("nada")).resolves.toEqual({ fuso: null, paradas: [] });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("limite estourado ou banco fora: página sem aviso, e a falha não fica guardada", async () => {
    m.limite.mockResolvedValueOnce({ allowed: false });
    await expect(ler("salao")).resolves.toEqual({ fuso: null, paradas: [] });
    m.rpc.mockResolvedValueOnce({ data: null, error: { message: "fora" } });
    await expect(ler("salao")).resolves.toEqual({ fuso: null, paradas: [] });
    await expect(ler("salao")).resolves.toMatchObject({ paradas: [PARADA] });
  });
});
