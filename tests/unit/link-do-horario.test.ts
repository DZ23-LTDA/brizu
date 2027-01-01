import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { criarLinkDoHorario, hashDoToken } = await import("@/lib/link-do-horario.server");
const { chamarLink, porqueNaoRemarcou, tokenDoEndereco } = await import("@/lib/link-do-horario");

describe("link do horário: criação", () => {
  beforeEach(() => rpc.mockReset().mockResolvedValue({ data: true, error: null }));

  it("o banco recebe só o SHA-256; o token sai depois do #", async () => {
    const link = (await criarLinkDoHorario("ag-1", "https://brizu.app/"))!;
    const token = link.split("#t=")[1]!;
    expect(link).toBe(`https://brizu.app/horario#t=${token}`);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes
    expect(rpc).toHaveBeenCalledWith("brizu_criar_link_do_horario", {
      _appointment_id: "ag-1",
      _hash: hashDoToken(token),
    });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(token);
  });

  it("cada lembrete leva um token diferente", async () => {
    const a = await criarLinkDoHorario("ag-1", "https://brizu.app");
    const b = await criarLinkDoHorario("ag-1", "https://brizu.app");
    expect(a).not.toBe(b);
  });

  it.each([
    ["sem origem", null, { data: true, error: null }],
    ["horário encerrado", "https://brizu.app", { data: false, error: null }],
    ["banco falhou", "https://brizu.app", { data: null, error: { message: "x" } }],
  ])("sem link quando %s", async (_caso, origem, resposta) => {
    rpc.mockResolvedValue(resposta);
    expect(await criarLinkDoHorario("ag-1", origem)).toBeNull();
  });
});

describe("link do horário: página", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["#t=abcdefghijklmnopqrstuvwxyz", "abcdefghijklmnopqrstuvwxyz"],
    ["#t=curto", null],
    ["#t=abcdefghijklmnopqrstuvwxyz%20x", null],
    ["", null],
    ["#outra=1", null],
  ])("token de %j", (hash, esperado) => expect(tokenDoEndereco(hash)).toBe(esperado));

  it("manda o token no corpo, nunca no endereço", async () => {
    const buscar = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ situacao: "invalido" }, { status: 404 }),
    );
    vi.stubGlobal("fetch", buscar);
    expect(await chamarLink("ver", "segredo-segredo-segredo")).toEqual({ situacao: "invalido" });
    const [url, init] = buscar.mock.calls[0]!;
    expect(url).toBe("/api/public/horario");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      acao: "ver",
      token: "segredo-segredo-segredo",
    });
  });

  it("resposta fora do formato é falha, não tela quebrada", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "bloqueado" }, { status: 403 }));
    await expect(chamarLink("ver", "x")).rejects.toThrow();
  });

  it("limite vira 'espere'; erro do servidor vira falha", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 429 }));
    expect(await chamarLink("ver", "x")).toEqual({ situacao: "espere" });
    vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
    await expect(chamarLink("ver", "x")).rejects.toThrow();
  });
});

describe("remarcar: pedido e textos", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("o dia e o início vão no corpo, nunca no endereço", async () => {
    const pedidos: Array<[string, string]> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      pedidos.push([url, String(init.body)]);
      return Response.json({ situacao: "horarios", horarios: [] });
    });
    await chamarLink("horarios", "tok", { dia: "2099-01-05" });
    expect(pedidos).toEqual([
      ["/api/public/horario", '{"acao":"horarios","token":"tok","dia":"2099-01-05"}'],
    ]);
  });

  it("cada recusa diz o que fazer; código desconhecido manda falar com o estabelecimento", () => {
    expect(porqueNaoRemarcou("slot_taken")).toContain("Escolha outro");
    expect(porqueNaoRemarcou("reschedule_window_closed")).toContain("fale com o estabelecimento");
    expect(porqueNaoRemarcou("qualquer_outro")).toContain("Fale com o estabelecimento");
    expect(porqueNaoRemarcou("qualquer_outro")).not.toContain("qualquer_outro");
  });
});
