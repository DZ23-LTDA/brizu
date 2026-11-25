import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Renovação do acesso ao Google: as gravações só podem atingir a MESMA
 * conexão que foi lida (refresh token cifrado), nunca uma reconexão nova.
 */
const estado = {
  filtros: [] as [string, unknown][][],
  linhasGravadas: 1,
  estadoConexao: "CONNECTED",
};

vi.mock("@/integrations/supabase/client.server", () => {
  const linha = {
    professional_id: "p1",
    access_token: null,
    access_token_enc: null,
    refresh_token: null,
    refresh_token_enc: "cifra-antiga",
    expires_at: null,
    state: "CONNECTED",
  };
  return {
    supabaseAdmin: {
      from: () => {
        const filtros: [string, unknown][] = [];
        const q = {
          select: () => q,
          update: () => {
            estado.filtros.push(filtros);
            return q;
          },
          eq: (c: string, v: unknown) => {
            filtros.push([c, v]);
            return q;
          },
          neq: (c: string, v: unknown) => {
            filtros.push([`neq:${c}`, v]);
            return q;
          },
          maybeSingle: async () => ({
            data: { ...linha, state: estado.estadoConexao },
            error: null,
          }),
          then: (ok: (x: unknown) => void) =>
            ok({
              error: null,
              data: Array.from({ length: estado.linhasGravadas }, () => ({
                professional_id: "p1",
              })),
            }),
        };
        return q;
      },
    },
  };
});

vi.mock("@/lib/quest/secrets.server", () => ({
  decryptSecret: async (v: string | null) => (v ? `claro-${v}` : null),
  encryptSecret: async (v: string) => `cifra-${v}`,
  generateInviteToken: () => "t",
  hashInviteToken: () => "h",
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

beforeEach(() => {
  estado.filtros = [];
  estado.linhasGravadas = 1;
  estado.estadoConexao = "CONNECTED";
  process.env.GOOGLE_CLIENT_ID = "cliente";
  process.env.GOOGLE_CLIENT_SECRET = "segredo";
});

describe("getValidAccessToken: renovação presa à conexão lida", () => {
  it("renovação bem-sucedida grava só na conexão lida", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ access_token: "novo", expires_in: 3600 }))),
    );
    const g = await import("@/lib/quest/google-calendar-api.server");
    expect(await g.getValidAccessToken("p1", { estrito: true })).toBe("novo");
    const filtros = estado.filtros.at(-1)!;
    expect(filtros).toContainEqual(["refresh_token_enc", "cifra-antiga"]);
    // nunca reabre uma desconexão em andamento
    expect(filtros).toContainEqual(["neq:state", "DISCONNECTING"]);
  });

  it("erro de configuração do servidor (invalid_client) NUNCA marca a conexão vencida", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_client" }), { status: 401 })),
    );
    const g = await import("@/lib/quest/google-calendar-api.server");
    expect(await g.getValidAccessToken("p1")).toBeNull();
    expect(estado.filtros).toHaveLength(0);
    await expect(g.getValidAccessToken("p1", { estrito: true })).rejects.toThrow(/invalid_client/);
  });

  it("renovação recusada marca vencida só a conexão lida", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })),
    );
    const g = await import("@/lib/quest/google-calendar-api.server");
    expect(await g.getValidAccessToken("p1")).toBeNull();
    expect(estado.filtros.at(-1)!).toContainEqual(["refresh_token_enc", "cifra-antiga"]);
  });

  it("renovação recusada com reconexão no meio: modo estrito tenta de novo (não confirma inválido)", async () => {
    estado.linhasGravadas = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })),
    );
    const g = await import("@/lib/quest/google-calendar-api.server");
    await expect(g.getValidAccessToken("p1", { estrito: true })).rejects.toThrow(/marcar_vencido/);
  });

  it("conexão diferente da que o chamador leu: não devolve token (tenta de novo)", async () => {
    const fetchEspiao = vi.fn();
    vi.stubGlobal("fetch", fetchEspiao);
    const g = await import("@/lib/quest/google-calendar-api.server");
    await expect(
      g.getValidAccessToken("p1", { estrito: true, conexao: "cifra-de-outra-conta" }),
    ).rejects.toThrow(/conexao_mudou/);
    expect(fetchEspiao).not.toHaveBeenCalled();
  });

  it("renovação chega DEPOIS do clique em Desconectar: descarta o token (não reabre)", async () => {
    // o UPDATE condicional (state <> DISCONNECTING) não atinge nenhuma linha
    estado.linhasGravadas = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ access_token: "novo", expires_in: 3600 }))),
    );
    const g = await import("@/lib/quest/google-calendar-api.server");
    expect(await g.getValidAccessToken("p1")).toBeNull();
    expect(estado.filtros.at(-1)!).toContainEqual(["neq:state", "DISCONNECTING"]);
  });

  it("desconexão em andamento: não entrega token (nenhuma escrita nova no Google)", async () => {
    estado.estadoConexao = "DISCONNECTING";
    const fetchEspiao = vi.fn();
    vi.stubGlobal("fetch", fetchEspiao);
    const g = await import("@/lib/quest/google-calendar-api.server");
    expect(await g.getValidAccessToken("p1")).toBeNull();
    await expect(g.getValidAccessToken("p1", { estrito: true })).rejects.toThrow(/desconectando/);
    expect(fetchEspiao).not.toHaveBeenCalled();
  });

  it("reconectou no meio (nada gravado): modo estrito tenta de novo", async () => {
    estado.linhasGravadas = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ access_token: "novo", expires_in: 3600 }))),
    );
    const g = await import("@/lib/quest/google-calendar-api.server");
    await expect(g.getValidAccessToken("p1", { estrito: true })).rejects.toThrow(/gravar_renovado/);
  });
});
