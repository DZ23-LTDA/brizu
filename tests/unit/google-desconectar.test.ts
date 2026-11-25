import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Desconectar o Google: só apaga quando o Google CONFIRMA a revogação. A
 * limpeza (conexão lida + períodos ocupados) é uma transação no banco
 * (brizu_desconectar_google, verificada em supabase/verificacoes/google-desconectar.sql).
 */
const estado = {
  linha: null as Record<string, unknown> | null,
  chamadasRpc: [] as Record<string, unknown>[],
  respostaRpc: "ok" as string,
  // barreira: marcar DISCONNECTING antes de revogar / desfazer se falhar
  barreira: [] as string[],
  marcou: true,
  // envios ao Google ainda em andamento, um valor por consulta (último repete)
  emVoo: [0] as number[],
};

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: estado.linha, error: null }),
      };
      return q;
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_marcar_desconectando_google") {
        estado.barreira.push("marcou");
        return { data: estado.marcou, error: null };
      }
      if (nome === "brizu_envios_google_em_voo") {
        estado.barreira.push("esperou");
        const n = estado.emVoo.length > 1 ? estado.emVoo.shift()! : estado.emVoo[0];
        return { data: n, error: null };
      }
      if (nome === "brizu_cancelar_desconexao_google") {
        estado.barreira.push("desfez");
        return { data: null, error: null };
      }
      estado.chamadasRpc.push(args);
      return { data: estado.respostaRpc, error: null };
    },
  },
}));

vi.mock("@/lib/quest/secrets.server", () => ({
  // "cifra-ilegivel" simula envelope que não abre (configuração errada)
  decryptSecret: async (v: string | null) => (!v || v === "cifra-ilegivel" ? null : `claro-${v}`),
  encryptSecret: async (v: string) => `cifra-${v}`,
  generateInviteToken: () => "t",
  hashInviteToken: () => "h",
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

beforeEach(() => {
  estado.chamadasRpc = [];
  estado.respostaRpc = "ok";
  estado.barreira = [];
  estado.marcou = true;
  estado.emVoo = [0];
  estado.linha = {
    professional_id: "p1",
    refresh_token_enc: "cifra-refresh",
    access_token_enc: "cifra-acesso",
  };
});

function googleResponde(r: Response | Error) {
  const espiao = vi.fn(async () => {
    if (r instanceof Error) throw r;
    return r;
  });
  vi.stubGlobal("fetch", espiao);
  return espiao;
}

describe("disconnectGoogleCalendar", () => {
  it("Google confirma: revoga o refresh token e limpa a conexão lida", async () => {
    const espiao = googleResponde(new Response("", { status: 200 }));
    const g = await import("@/lib/quest/google-calendar-api.server");
    await g.disconnectGoogleCalendar("p1");
    const [, init] = espiao.mock.calls[0] as unknown as [string, { body: string }];
    expect(init.body).toContain("token=claro-cifra-refresh");
    expect(estado.chamadasRpc).toEqual([
      { p_professional: "p1", p_refresh_enc: "cifra-refresh", p_email: null },
    ]);
  });

  it("barreira vem ANTES da revogação; se a conexão já mudou, não revoga nada", async () => {
    estado.marcou = false;
    const espiao = googleResponde(new Response("", { status: 200 }));
    const g = await import("@/lib/quest/google-calendar-api.server");
    await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroConexaoGoogleMudou);
    expect(espiao).not.toHaveBeenCalled();
    expect(estado.chamadasRpc).toHaveLength(0);
  });

  it("espera os envios ao Google em andamento terminarem ANTES de revogar", async () => {
    estado.emVoo = [2, 1, 0];
    let esperasAntesDaRevogacao = 0;
    const espiao = vi.fn(async () => {
      esperasAntesDaRevogacao = estado.barreira.filter((b) => b === "esperou").length;
      return new Response("", { status: 200 });
    });
    vi.stubGlobal("fetch", espiao);
    const g = await import("@/lib/quest/google-calendar-api.server");
    await g.disconnectGoogleCalendar("p1");
    expect(esperasAntesDaRevogacao).toBe(3);
    expect(estado.chamadasRpc).toHaveLength(1);
  });

  it("token já inválido no Google (400 invalid_token): pode limpar", async () => {
    googleResponde(new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 }));
    const g = await import("@/lib/quest/google-calendar-api.server");
    await g.disconnectGoogleCalendar("p1");
    expect(estado.chamadasRpc).toHaveLength(1);
  });

  for (const [nome, resposta] of [
    ["Google fora do ar (503)", new Response("", { status: 503 })],
    ["limite do Google (429)", new Response("", { status: 429 })],
    ["outra recusa (400 sem invalid_token)", new Response("{}", { status: 400 })],
    ["sem rede", new Error("rede")],
  ] as const) {
    it(`${nome}: NÃO apaga nada, desfaz a barreira e avisa para tentar de novo`, async () => {
      googleResponde(resposta);
      const g = await import("@/lib/quest/google-calendar-api.server");
      await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroRevogacaoGoogle);
      expect(estado.chamadasRpc).toHaveLength(0);
      expect(estado.barreira).toEqual(["marcou", "esperou", "desfez"]);
    });
  }

  for (const [nome, linha] of [
    [
      "refresh ilegível sem access",
      { refresh_token_enc: "cifra-ilegivel", access_token_enc: null },
    ],
    [
      "refresh ilegível com access legível",
      { refresh_token_enc: "cifra-ilegivel", access_token_enc: "cifra-acesso" },
    ],
    [
      "access ilegível com refresh legível",
      { refresh_token_enc: "cifra-refresh", access_token_enc: "cifra-ilegivel" },
    ],
  ] as const) {
    it(`${nome}: NÃO revoga só metade nem apaga`, async () => {
      estado.linha = { professional_id: "p1", ...linha };
      const espiao = googleResponde(new Response("", { status: 200 }));
      const g = await import("@/lib/quest/google-calendar-api.server");
      await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroRevogacaoGoogle);
      expect(espiao).not.toHaveBeenCalled();
      expect(estado.chamadasRpc).toHaveLength(0);
    });
  }

  it("sem chave nenhuma: não há o que revogar no Google, limpa", async () => {
    estado.linha = { professional_id: "p1", refresh_token_enc: null, access_token_enc: null };
    const espiao = googleResponde(new Response("", { status: 200 }));
    const g = await import("@/lib/quest/google-calendar-api.server");
    await g.disconnectGoogleCalendar("p1");
    expect(espiao).not.toHaveBeenCalled();
    expect(estado.chamadasRpc).toEqual([
      { p_professional: "p1", p_refresh_enc: null, p_email: null },
    ]);
  });

  it("já desconectado: repetir ainda limpa períodos que sobraram", async () => {
    estado.linha = null;
    const espiao = googleResponde(new Response("", { status: 200 }));
    const g = await import("@/lib/quest/google-calendar-api.server");
    await g.disconnectGoogleCalendar("p1");
    expect(espiao).not.toHaveBeenCalled();
    expect(estado.chamadasRpc).toEqual([
      { p_professional: "p1", p_refresh_enc: null, p_email: null },
    ]);
  });

  it("reconectou outra conta no meio: erro claro, conexão nova intacta", async () => {
    estado.respostaRpc = "mudou";
    googleResponde(new Response("", { status: 200 }));
    const g = await import("@/lib/quest/google-calendar-api.server");
    await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroConexaoGoogleMudou);
  });

  it("as duas telas mostram mensagem clara nos dois casos", () => {
    const rota = readFileSync(
      "src/routes/api/professionals/$professionalId/google-calendar/index.ts",
      "utf8",
    );
    expect(rota).toContain("GOOGLE_REVOKE_FAILED");
    expect(rota).toContain("GOOGLE_CONNECTION_CHANGED");
    const fn = readFileSync("src/lib/google-calendar.functions.ts", "utf8");
    expect(fn).toContain("O Google não confirmou a desconexão agora");
    expect(fn).toContain("Uma nova conta Google foi conectada enquanto desconectava");
  });
});
