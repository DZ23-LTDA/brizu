import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3448: o número do WhatsApp conectado por QR. Forma da resposta lida no código da Evolution 2.3.7. */
const m = vi.hoisted(() => ({ captura: vi.fn(), aviso: vi.fn() }));
vi.mock("@/lib/atendimento/evolution-status-fence.server", () => ({
  captureEvolutionStatusSnapshot: m.captura,
  applyEvolutionStatusSnapshot: vi.fn(),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: m.aviso, error: m.aviso },
}));
const { numeroConectadoDaLoja } = await import("@/lib/atendimento/evolution.server");

const JID = "5511900003448@s.whatsapp.net";
let estado: Response | Error;
let ficha: unknown;
beforeEach(() => {
  vi.stubEnv("EVOLUTION_API_URL", "https://evolution.invalid");
  vi.stubEnv("EVOLUTION_API_KEY", "chave-de-teste");
  m.captura.mockReset().mockResolvedValue({ instanceName: "loja_a" });
  m.aviso.mockReset();
  ficha = [{ name: "loja_a", ownerJid: JID, token: "token-da-instancia" }];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/instance/fetchInstances")) return Response.json(ficha);
      if (estado instanceof Error) throw estado;
      return estado;
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const com = (state: string) => Response.json({ instance: { state } });
const leuFicha = () =>
  vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("fetchInstances"));

describe("número conectado", () => {
  it("conexão aberta: o número da ficha, com ou sem o aparelho no fim", async () => {
    estado = com("open");
    expect(await numeroConectadoDaLoja("a")).toBe("5511900003448");
    estado = com("open");
    ficha = [{ name: "loja_a", ownerJid: "5511900003448:12@s.whatsapp.net" }];
    expect(await numeroConectadoDaLoja("a")).toBe("5511900003448");
  });

  it.each(["close", "connecting"])("%s: desconectado, e a ficha velha não é lida", async (s) => {
    estado = com(s);
    expect(await numeroConectadoDaLoja("a")).toBeNull();
    expect(leuFicha()).toBe(false);
  });

  it("sem instância, ou instância apagada no provedor: desconectado", async () => {
    m.captura.mockResolvedValue({ instanceName: null });
    expect(await numeroConectadoDaLoja("a")).toBeNull();
    m.captura.mockResolvedValue({ instanceName: "loja_a" });
    estado = new Response("{}", { status: 404 });
    expect(await numeroConectadoDaLoja("a")).toBeNull();
  });

  it("ficha de outra instância, sem dono ou com outro formato: não se sabe", async () => {
    for (const f of [
      [{ name: "loja_b", ownerJid: JID }],
      [{ name: "loja_a", ownerJid: null }],
      {},
    ]) {
      estado = com("open");
      ficha = f;
      expect(await numeroConectadoDaLoja("a")).toBeUndefined();
    }
  });

  it("provedor fora: não se sabe, e o registro não leva a resposta", async () => {
    estado = new Error("rede");
    expect(await numeroConectadoDaLoja("a")).toBeUndefined();
    expect(JSON.stringify(m.aviso.mock.calls)).not.toContain("token-da-instancia");
  });
});
