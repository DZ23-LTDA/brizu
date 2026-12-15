import { beforeEach, describe, expect, it, vi } from "vitest";

/** POST /api/public/horario: tamanho, limites e nada do token em lugar nenhum. */
const rpc = vi.fn();
const limite = vi.fn();
const erros = vi.fn();
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("@/lib/rate-limit.server", () => ({
  checkRateLimit: (...a: unknown[]) => limite(...a),
  getClientIp: () => "203.0.113.9",
}));
vi.mock("@/lib/logger", () => ({ logger: { error: erros, warn: vi.fn(), info: vi.fn() } }));

const { responderPeloLink } = await import("@/lib/link-do-horario-rota.server");
const { hashDoToken } = await import("@/lib/link-do-horario.server");

const TOKEN = "tokentokentokentokentokentokentoken";
const HORARIO = { loja: "Loja", nao_cancela: null };
const pedir = (corpo: unknown, cabecalhos: Record<string, string> = {}) =>
  responderPeloLink(
    new Request("https://brizu.app/api/public/horario", {
      method: "POST",
      headers: { origin: "https://brizu.app", ...cabecalhos },
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }),
  );

beforeEach(() => {
  rpc
    .mockReset()
    .mockImplementation(async (nome: string) =>
      nome === "brizu_horario_pelo_link"
        ? { data: HORARIO, error: null }
        : { data: nome === "brizu_link_cancelar" ? "cancelado" : true, error: null },
    );
  limite.mockReset().mockResolvedValue({ allowed: true });
  erros.mockReset();
});

describe("rota do link do horário", () => {
  it("ver: devolve o horário sem guardar em cache nem vazar o endereço", async () => {
    const r = await pedir({ acao: "ver", token: TOKEN });
    expect(await r.json()).toEqual({ situacao: "ok", horario: HORARIO });
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(rpc.mock.calls).toEqual([["brizu_horario_pelo_link", { _hash: hashDoToken(TOKEN) }]]);
  });

  it("limita por IP (sem o IP cru) e por token (pelo hash)", async () => {
    await pedir({ acao: "ver", token: TOKEN });
    const chaves = limite.mock.calls.map((c) => c.slice(0, 3));
    expect(chaves).toEqual([
      [expect.stringMatching(/^horario:ip:[0-9a-f]{32}$/), 60, 3600],
      [`horario:token:${hashDoToken(TOKEN)}`, 30, 3600],
    ]);
    expect(JSON.stringify(chaves)).not.toContain("203.0.113.9");
    expect(JSON.stringify(chaves)).not.toContain(TOKEN);
  });

  it.each([
    ["por IP", [false, true]],
    ["por token", [true, false]],
  ])("limite %s estourado: 429 e o banco não é tocado", async (_qual, [ip, token]) => {
    limite
      .mockReset()
      .mockResolvedValueOnce({ allowed: ip })
      .mockResolvedValueOnce({ allowed: token });
    const r = await pedir({ acao: "cancelar", token: TOKEN });
    expect(r.status).toBe(429);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["ação desconhecida", { acao: "apagar", token: TOKEN }, {}],
    ["token torto", { acao: "cancelar", token: "x y" }, {}],
    ["corpo que não é JSON", "{", {}],
    ["corpo grande", { acao: "ver", token: TOKEN, lixo: "x".repeat(600) }, {}],
  ])("%s: inválido antes de qualquer leitura", async (_caso, corpo, cabecalhos) => {
    const r = await pedir(corpo, cabecalhos as Record<string, string>);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ situacao: "invalido" });
    expect(rpc).not.toHaveBeenCalled();
    expect(limite).not.toHaveBeenCalled();
  });

  it("atrás do proxy o endereço interno difere do público: a página continua funcionando", async () => {
    const r = await responderPeloLink(
      new Request("http://localhost:3000/api/public/horario", {
        method: "POST",
        headers: { origin: "https://brizu.app" },
        body: JSON.stringify({ acao: "ver", token: TOKEN }),
      }),
    );
    expect(r.status).toBe(200);
  });

  it("corpo grande sem cabeçalho de tamanho é cortado enquanto chega", async () => {
    let lidos = 0;
    const corpo = new ReadableStream({
      pull(c) {
        lidos += 1;
        if (lidos > 200) return c.close();
        c.enqueue(new TextEncoder().encode("x".repeat(100)));
      },
    });
    const r = await responderPeloLink(
      new Request("https://brizu.app/api/public/horario", {
        method: "POST",
        body: corpo,
        duplex: "half",
      } as RequestInit),
    );
    expect(r.status).toBe(404);
    expect(lidos).toBeLessThan(20);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("cancelar: cancelado, inválido ou recusado com o motivo", async () => {
    expect(await (await pedir({ acao: "cancelar", token: TOKEN })).json()).toEqual({
      situacao: "cancelado",
    });
    rpc.mockResolvedValue({ data: "invalido", error: null });
    expect((await pedir({ acao: "cancelar", token: TOKEN })).status).toBe(404);
    rpc.mockResolvedValue({ data: "janela", error: null });
    const recusado = await pedir({ acao: "cancelar", token: TOKEN });
    expect(recusado.status).toBe(409);
    expect(await recusado.json()).toEqual({ situacao: "recusado", motivo: "janela" });
  });

  it("confirmar: grava e devolve o horário atualizado", async () => {
    await pedir({ acao: "confirmar", token: TOKEN });
    expect(rpc.mock.calls.map((c) => c[0])).toEqual([
      "brizu_link_confirmar_presenca",
      "brizu_horario_pelo_link",
    ]);
  });

  it("link que não vale: a mesma resposta", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const r = await pedir({ acao: "ver", token: TOKEN });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ situacao: "invalido" });
  });

  it("falha do banco: 500, sem o token nem o hash no registro", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "fora do ar" } });
    expect((await pedir({ acao: "cancelar", token: TOKEN })).status).toBe(500);
    const registrado = JSON.stringify(erros.mock.calls);
    expect(registrado).not.toContain(TOKEN);
    expect(registrado).not.toContain(hashDoToken(TOKEN));
  });
});
