import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Renovação do acesso ao Google: as gravações só podem atingir a MESMA
 * conexão que foi lida (refresh token cifrado), nunca uma reconexão nova.
 * Mock único do Supabase em modo estrito (correção 11): a conexão vive em
 * `professional_calendar_tokens` e o teste confere o que ficou gravado nela
 * (e na linha de outro profissional), inclusive quando o banco muda no meio
 * da renovação (reconexão ou Desconectar durante o pedido ao Google).
 */
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/quest/secrets.server", () => ({
  decryptSecret: async (v: string | null) => (v ? `claro-${v}` : null),
  encryptSecret: async (v: string) => `cifra-${v}`,
  generateInviteToken: () => "t",
  hashInviteToken: () => "h",
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

type Linha = Record<string, unknown>;
const conexao = (extra: Linha = {}): Linha => ({
  professional_id: "p1",
  provider: "google",
  access_token: null,
  access_token_enc: null,
  refresh_token: null,
  refresh_token_enc: "cifra-antiga",
  expires_at: null,
  state: "CONNECTED",
  error_message: null,
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});
// outro profissional com a MESMA chave: nenhuma gravação de p1 pode atingi-lo
const outro = (): Linha => ({ ...conexao(), professional_id: "p2" });

function montar(linhas: Linha[], extra: Pick<OpcoesSupabaseMock, "erros"> = {}) {
  estado.sb = makeSupabaseMock(
    { professional_calendar_tokens: linhas },
    { gravar: true, ...extra },
  );
}
const linhaDe = (id: string) =>
  estado.sb!.tabelas.professional_calendar_tokens!.find((l) => l.professional_id === id);
// toda escrita (update/insert/upsert/delete); as funções do banco ficam em chamadasRpc
const gravacoes = () => estado.sb!.chamadas.filter((c) => c.operacao !== "select");

/** O Google responde `resposta`; antes, `noMeio` muda o banco (corrida). */
function googleResponde(resposta: () => Response, noMeio?: () => void) {
  const espiao = vi.fn(async (_url: string, _init?: { body?: string }) => {
    noMeio?.();
    return resposta();
  });
  vi.stubGlobal("fetch", espiao);
  return espiao;
}
const renovou = () =>
  new Response(JSON.stringify({ access_token: "novo", expires_in: 3600 }), { status: 200 });
const recusou = (error: string, status: number) =>
  new Response(JSON.stringify({ error }), { status });
const reconectou = () => Object.assign(linhaDe("p1")!, { refresh_token_enc: "cifra-nova" });
const desconectando = () => Object.assign(linhaDe("p1")!, { state: "DISCONNECTING" });
const api = () => import("@/lib/quest/google-calendar-api.server");

beforeEach(() => {
  montar([conexao(), outro()]);
  process.env.GOOGLE_CLIENT_ID = "cliente";
  process.env.GOOGLE_CLIENT_SECRET = "segredo";
});

describe("getValidAccessToken: renovação presa à conexão lida", () => {
  it("renovação bem-sucedida grava só na conexão lida", async () => {
    const espiao = googleResponde(renovou);
    const g = await api();
    expect(await g.getValidAccessToken("p1", { estrito: true })).toBe("novo");
    // o refresh token usado é o da conexão lida
    expect(String(espiao.mock.calls[0]![1]!.body)).toContain("refresh_token=claro-cifra-antiga");
    const p1 = linhaDe("p1")!;
    expect(p1).toMatchObject({
      access_token_enc: "cifra-novo",
      access_token: null,
      state: "CONNECTED",
      refresh_token_enc: "cifra-antiga",
    });
    expect(Date.parse(String(p1.expires_at))).toBeGreaterThan(Date.now() + 3000_000);
    expect(linhaDe("p2")).toEqual(outro());
    // nunca reabre uma desconexão em andamento
    expect(gravacoes()[0]!.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "refresh_token_enc", "cifra-antiga"],
        ["neq", "state", "DISCONNECTING"],
      ]),
    );
  });

  it("access token ainda válido: devolve sem ir ao Google nem gravar", async () => {
    montar([
      conexao({
        access_token_enc: "cifra-atual",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
    ]);
    const espiao = googleResponde(renovou);
    expect(await (await api()).getValidAccessToken("p1", { estrito: true })).toBe(
      "claro-cifra-atual",
    );
    expect(espiao).not.toHaveBeenCalled();
    expect(gravacoes()).toEqual([]);
    expect(estado.sb!.chamadasRpc).toEqual([]);
  });

  it("erro de configuração do servidor (invalid_client) NUNCA marca a conexão vencida", async () => {
    googleResponde(() => recusou("invalid_client", 401));
    const g = await api();
    expect(await g.getValidAccessToken("p1")).toBeNull();
    expect(gravacoes()).toEqual([]);
    expect(estado.sb!.chamadasRpc).toEqual([]);
    await expect(g.getValidAccessToken("p1", { estrito: true })).rejects.toThrow(/invalid_client/);
    expect(linhaDe("p1")).toEqual(conexao());
  });

  it("Google fora do ar (503) ou limite (429): nunca marca vencida", async () => {
    for (const status of [503, 429]) {
      googleResponde(() => new Response("", { status }));
      const g = await api();
      expect(await g.getValidAccessToken("p1")).toBeNull();
      await expect(g.getValidAccessToken("p1", { estrito: true })).rejects.toThrow(
        new RegExp(`renovar_${status}`),
      );
    }
    expect(gravacoes()).toEqual([]);
    expect(estado.sb!.chamadasRpc).toEqual([]);
    expect(linhaDe("p1")).toEqual(conexao());
  });

  it("renovação recusada marca vencida só a conexão lida", async () => {
    googleResponde(() => recusou("invalid_grant", 400));
    expect(await (await api()).getValidAccessToken("p1")).toBeNull();
    expect(linhaDe("p1")).toMatchObject({
      state: "TOKEN_EXPIRED",
      error_message: "refresh_failed",
      refresh_token_enc: "cifra-antiga",
    });
    expect(linhaDe("p2")).toEqual(outro());
    expect(gravacoes()[0]!.filtros).toContainEqual(["eq", "refresh_token_enc", "cifra-antiga"]);
  });

  it("renovação recusada com reconexão no meio: modo estrito tenta de novo (não confirma inválido)", async () => {
    googleResponde(() => recusou("invalid_grant", 400), reconectou);
    await expect((await api()).getValidAccessToken("p1", { estrito: true })).rejects.toThrow(
      /marcar_vencido/,
    );
    // a conexão nova continua conectada
    expect(linhaDe("p1")).toEqual(conexao({ refresh_token_enc: "cifra-nova" }));
  });

  it("renovação recusada e o banco falha ao marcar: estrito tenta de novo", async () => {
    montar([conexao()], {
      erros: { "professional_calendar_tokens.update": { message: "banco fora do ar" } },
    });
    googleResponde(() => recusou("invalid_grant", 400));
    await expect((await api()).getValidAccessToken("p1", { estrito: true })).rejects.toThrow(
      /marcar_vencido/,
    );
  });

  it("conexão diferente da que o chamador leu: não devolve token (tenta de novo)", async () => {
    const fetchEspiao = googleResponde(renovou);
    const g = await api();
    await expect(
      g.getValidAccessToken("p1", { estrito: true, conexao: "cifra-de-outra-conta" }),
    ).rejects.toThrow(/conexao_mudou/);
    expect(fetchEspiao).not.toHaveBeenCalled();
    // quem já leu a conexão e não acha mais a linha viu uma desconexão no meio
    montar([outro()]);
    await expect(g.getValidAccessToken("p1", { conexao: "cifra-antiga" })).rejects.toThrow(
      /conexao_mudou/,
    );
    // sem conexão lida antes: só "sem token"
    expect(await g.getValidAccessToken("p1")).toBeNull();
    expect(fetchEspiao).not.toHaveBeenCalled();
  });

  it("erro ao ler a conexão: estrito lança temporário (não parece 'sem token')", async () => {
    montar([conexao()], {
      erros: { "professional_calendar_tokens.select": { message: "banco fora do ar" } },
    });
    const fetchEspiao = googleResponde(renovou);
    const g = await api();
    await expect(g.getValidAccessToken("p1", { estrito: true })).rejects.toThrow(
      g.ErroTemporarioToken,
    );
    expect(fetchEspiao).not.toHaveBeenCalled();
  });

  it("renovação chega DEPOIS do clique em Desconectar: descarta o token (não reabre)", async () => {
    // o UPDATE condicional (state <> DISCONNECTING) não atinge nenhuma linha
    googleResponde(renovou, desconectando);
    expect(await (await api()).getValidAccessToken("p1")).toBeNull();
    expect(linhaDe("p1")).toEqual(conexao({ state: "DISCONNECTING" }));
  });

  it("desconexão em andamento: não entrega token (nenhuma escrita nova no Google)", async () => {
    montar([conexao({ state: "DISCONNECTING" })]);
    const fetchEspiao = googleResponde(renovou);
    const g = await api();
    expect(await g.getValidAccessToken("p1")).toBeNull();
    await expect(g.getValidAccessToken("p1", { estrito: true })).rejects.toThrow(/desconectando/);
    expect(fetchEspiao).not.toHaveBeenCalled();
  });

  it("reconectou no meio (nada gravado): modo estrito tenta de novo", async () => {
    googleResponde(renovou, reconectou);
    await expect((await api()).getValidAccessToken("p1", { estrito: true })).rejects.toThrow(
      /gravar_renovado/,
    );
    // o token da conta antiga não foi gravado sobre a conexão nova
    expect(linhaDe("p1")).toEqual(conexao({ refresh_token_enc: "cifra-nova" }));
  });

  it("erro do banco ao gravar o token renovado: descarta o token", async () => {
    montar([conexao()], {
      erros: { "professional_calendar_tokens.update": { message: "banco fora do ar" } },
    });
    googleResponde(renovou);
    const g = await api();
    expect(await g.getValidAccessToken("p1")).toBeNull();
    await expect(g.getValidAccessToken("p1", { estrito: true })).rejects.toThrow(/gravar_renovado/);
  });
});
