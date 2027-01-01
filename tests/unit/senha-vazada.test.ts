import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R64-A, commit 3: senha que já vazou é recusada. O ataque é a lista de senhas vazadas testada contra
 * as contas do Brizu. Só o prefixo de 5 caracteres do hash sai do aparelho.
 */
const m = vi.hoisted(() => ({
  permitido: true,
  aviso: vi.fn(),
  chaves: [] as string[],
  prazos: [] as unknown[],
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler: (h: (a: { data: unknown }) => unknown) => async (a: { data: unknown }) =>
        h({ data: validar(a.data) }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => new Request("http://localhost/"),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: m.aviso } }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  getClientIp: () => "10.0.0.1",
  checkRateLimit: async (chave: string, _limite: number, _janela: number, prazo: unknown) => {
    m.chaves.push(chave);
    m.prazos.push(prazo);
    return { allowed: m.permitido };
  },
}));

const { senhaVazada } = await import("@/lib/conta/senha-vazada");
const { finaisDeSenhaVazada } = await import("@/lib/conta/senha-vazada.functions");

// SHA-1 de "password": 5BAA6 1E4C9B93F3F0682250B6CF8331B7EE68FD8
const FINAL = "1E4C9B93F3F0682250B6CF8331B7EE68FD8";
const HORA = 3_600_000;
let relogio = Date.parse("2026-12-26T12:00:00Z");
const buscar = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  // cada teste começa com o cache do anterior vencido
  relogio += 10 * HORA;
  vi.useFakeTimers({ now: relogio, toFake: ["Date"] });
  vi.clearAllMocks();
  m.permitido = true;
  m.chaves = [];
  m.prazos = [];
  buscar.mockImplementation(
    async () => new Response(`0018A45C4D1DEF81644B54AB7F969B88D65:10\r\n${FINAL}:52373976\r\n`),
  );
  vi.stubGlobal("fetch", buscar);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("senha vazada", () => {
  it("ataque: a senha da lista é reconhecida; uma que não está na lista passa", async () => {
    expect(await senhaVazada("password")).toBe(true);
    expect(await senhaVazada("uma frase que ninguém usou 7319")).toBe(false);
  });

  it("só o prefixo de 5 caracteres sai: nem a senha, nem o hash inteiro", async () => {
    await senhaVazada("password");
    const [url, init] = buscar.mock.calls[0]!;
    expect(url).toBe("https://api.pwnedpasswords.com/range/5BAA6");
    expect(JSON.stringify(init)).toContain("Add-Padding");
    expect(`${url}${JSON.stringify(init)}`).not.toMatch(/password["\s]|1E4C9B/);
  });

  it("linha de enchimento (contagem 0) não reprova a senha", async () => {
    buscar.mockResolvedValue(new Response(`${FINAL}:0\n`));
    expect(await senhaVazada("password")).toBe(false);
  });

  it.each([
    ["serviço fora", () => buscar.mockRejectedValue(new Error("sem rede"))],
    ["página de erro com 200", () => buscar.mockResolvedValue(new Response("<html>erro</html>"))],
    ["resposta 503", () => buscar.mockResolvedValue(new Response("", { status: 503 }))],
  ])("%s: não impede a pessoa, e a falha vai ao log sem o prefixo", async (_n, cair) => {
    cair();
    expect(await senhaVazada("password")).toBe(false);
    expect(m.aviso).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(m.aviso.mock.calls)).not.toContain("5BAA6");
  });

  it("o mesmo prefixo dentro de uma hora não consulta de novo; depois, consulta", async () => {
    expect(await senhaVazada("password")).toBe(true);
    expect(await senhaVazada("password")).toBe(true);
    expect(buscar).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + HORA + 1);
    expect(await senhaVazada("password")).toBe(true);
    expect(buscar).toHaveBeenCalledTimes(2);
  });

  it("a falha não fica guardada: a próxima consulta tenta de novo", async () => {
    buscar.mockRejectedValueOnce(new Error("sem rede"));
    expect(await senhaVazada("password")).toBe(false);
    expect(await senhaVazada("password")).toBe(true);
  });

  it("banco e serviço de fora dividem um prazo curto, e o navegador também tem o seu", async () => {
    const prazos = vi.spyOn(AbortSignal, "timeout");
    await senhaVazada("password");
    expect(prazos.mock.calls.map(([ms]) => ms)).toEqual([4000, 2500]);
    expect(buscar.mock.calls[0]![1]!.signal).toBe(prazos.mock.results[1]!.value);
    expect(m.prazos).toEqual([prazos.mock.results[1]!.value]);
    prazos.mockRestore();
  });

  it("muitas consultas do mesmo endereço: para de consultar o serviço de fora", async () => {
    m.permitido = false;
    expect(await senhaVazada("password")).toBe(false);
    expect(buscar).not.toHaveBeenCalled();
    expect(m.chaves).toEqual(["senha-vazada:10.0.0.1"]);
    // o log diz que pulou, sem o prefixo nem o endereço
    expect(m.aviso).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(m.aviso.mock.calls)).not.toMatch(/5BAA6|10\.0\.0\.1/);
  });

  it("o servidor só aceita o prefixo: hash inteiro ou senha são recusados", async () => {
    const consultar = finaisDeSenhaVazada as unknown as (a: { data: unknown }) => Promise<unknown>;
    for (const prefixo of [`5BAA6${FINAL}`, "password", "../x", "5baa6"]) {
      await expect(consultar({ data: { prefixo } })).rejects.toThrow();
    }
    expect(buscar).not.toHaveBeenCalled();
  });
});
