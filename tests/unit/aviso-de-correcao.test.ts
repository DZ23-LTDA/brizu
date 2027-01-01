/** O aviso da correção feita pela plataforma (20261124003740): só pela instância da plataforma, e só a entrega o marca. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  instancia: "brizu-plataforma" as string | undefined,
  enviados: [] as unknown[][],
  falhaNoEnvio: false,
}));
vi.mock("@/lib/config/ambiente.server", () => ({ lerAmbiente: () => m.instancia }));
vi.mock("@/lib/config/publico", () => ({ origemDoSite: () => "https://brizu.com.br" }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  sendText: async (...a: unknown[]) => {
    if (m.falhaNoEnvio) throw new Error("fora do ar");
    m.enviados.push(a);
  },
}));

const { enviarAvisosDeCorrecao } = await import("@/lib/lgpd/aviso-de-correcao.server");

const aviso = {
  id: "p1",
  fone: "11977770001",
  aviso: "corrigido",
  campos: ["telefone", "nome"],
  loja: "Salão da Ana",
  slug: "salao-da-ana",
};

/** Entrega uma fila: cada reserva tira um. */
function banco(fila: unknown[]) {
  const chamadas: [string, unknown?][] = [];
  const rpc = async (fn: string, args?: unknown) => {
    chamadas.push([fn, args]);
    return {
      data: fn === "lgpd_reservar_aviso_de_correcao" ? fila.splice(0, 1) : null,
      error: null,
    };
  };
  return { chamadas, rpc };
}
const entregues = (c: [string, unknown?][]) =>
  c.filter(([f]) => f === "lgpd_aviso_de_correcao_entregue");

beforeEach(() => {
  m.instancia = "brizu-plataforma";
  m.enviados = [];
  m.falhaNoEnvio = false;
});

describe("aviso da correção", () => {
  it("diz o que foi corrigido e onde, ao número da ficha, e registra a entrega", async () => {
    const b = banco([aviso]);
    expect(await enviarAvisosDeCorrecao(b.rpc)).toEqual({
      enviados: 1,
      sem_envio: 0,
      falhou: false,
    });
    expect(m.enviados).toEqual([
      [
        "brizu-plataforma",
        "5511977770001",
        "Seu pedido foi atendido: o Brizu corrigiu nome e telefone no estabelecimento Salão da Ana.",
      ],
    ]);
    expect(entregues(b.chamadas)).toEqual([
      ["lgpd_aviso_de_correcao_entregue", { _pedido_id: "p1" }],
    ]);
  });

  it("o que segue aberto oferece apagar os dados, com o link do estabelecimento", async () => {
    await enviarAvisosDeCorrecao(banco([{ ...aviso, aviso: "aberto", campos: null }]).rpc);
    expect(m.enviados[0][2]).toBe(
      "Não há ninguém do estabelecimento para responder agora. Seu pedido de correção continua aberto. Se preferir, você pode pedir para apagar seus dados em https://brizu.com.br/lgpd?loja=salao-da-ana#apagar-meus-dados: isso não depende do estabelecimento.",
    );
  });

  it.each([
    ["sem instância", undefined, aviso, false],
    ["pela instância de um estabelecimento", "dz23_1b4e28ba2fa1", aviso, false],
    ["sem telefone na ficha", "brizu-plataforma", { ...aviso, fone: null }, false],
    ["com o WhatsApp fora do ar", "brizu-plataforma", aviso, true],
  ])(
    "%s não registra entrega: a plataforma vê que não saiu",
    async (_nome, instancia, a, falha) => {
      m.instancia = instancia;
      m.falhaNoEnvio = falha;
      const b = banco([a]);
      expect(await enviarAvisosDeCorrecao(b.rpc)).toEqual({
        enviados: 0,
        sem_envio: 1,
        falhou: false,
      });
      expect(m.enviados).toEqual([]);
      expect(entregues(b.chamadas)).toEqual([]);
    },
  );

  it("banco fora do ar é alerta, e nada sai", async () => {
    const r = await enviarAvisosDeCorrecao(async () => ({ data: null, error: { code: "57014" } }));
    expect(r.falhou).toBe(true);
    expect(m.enviados).toEqual([]);
  });
});
