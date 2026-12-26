import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Desconectar o Google: só apaga quando o Google CONFIRMA a revogação. A
 * limpeza (conexão lida + períodos ocupados) é uma transação no banco
 * (brizu_desconectar_google, verificada em supabase/verificacoes/google-desconectar.sql).
 *
 * Mock único do Supabase em modo estrito (correção 11): a conexão é lida de
 * `professional_calendar_tokens`. As funções do banco são stand-ins que
 * reproduzem as regras de supabase/migrations/20261124001310_brizu_google_tentativa.sql
 * (marca/desfaz por `refresh_token_enc IS NOT DISTINCT FROM`; a limpeza apaga
 * só a conexão lida e os períodos de origem 'GOOGLE'/'google_sync'; mesma
 * conta reconectada no meio vira TOKEN_EXPIRED). Elas NÃO substituem
 * supabase/verificacoes/google-desconectar.sql (Postgres de verdade): só dão
 * ao servidor respostas coerentes com o banco. O teste confere o que sobrou
 * nas tabelas — inclusive a conexão e os períodos de outro profissional — e a
 * ordem das funções chamadas.
 * As regras transacionais (atomicidade, travas, corridas) dessas funções são
 * provadas contra o Postgres de verdade pelos arquivos de supabase/verificacoes,
 * executados no job `banco-local` do CI (scripts/test-db-local.mjs).
 */
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  // envios ao Google ainda em andamento, um valor por consulta (último repete)
  emVoo: [0] as number[],
  // roda ao abrir as chaves: entre a leitura da conexão e a barreira
  aoDecifrar: null as null | (() => void),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/secrets.server", () => ({
  // "cifra-ilegivel" simula envelope que não abre (configuração errada)
  decryptSecret: async (v: string | null) => {
    estado.aoDecifrar?.();
    return !v || v === "cifra-ilegivel" ? null : `claro-${v}`;
  },
  encryptSecret: async (v: string) => `cifra-${v}`,
  generateInviteToken: () => "t",
  hashInviteToken: () => "h",
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

type Linha = Record<string, unknown>;
const conexao = (extra: Linha = {}): Linha => ({
  professional_id: "p1",
  provider: "google",
  state: "CONNECTED",
  refresh_token_enc: "cifra-refresh",
  access_token_enc: "cifra-acesso",
  email: null,
  ...extra,
});
const conexaoP2 = (): Linha => ({ ...conexao(), professional_id: "p2" });
const periodos = (): Linha[] => [
  { id: "b1", professional_id: "p1", source: "GOOGLE" },
  { id: "b2", professional_id: "p2", source: "GOOGLE" },
  { id: "b4", professional_id: "p1", source: "google_sync" },
  // período que não veio do Google: a desconexão não o apaga
  { id: "b3", professional_id: "p1", source: "manual" },
];
/** `IS NOT DISTINCT FROM` do SQL: nulo é igual a nulo. */
const mesma = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
const normal = (v: unknown) => String(v).trim().toLowerCase();
type Args = { p_professional: string; p_refresh_enc: string | null; p_email?: string | null };

/** Funções do banco simuladas sobre as tabelas do mock (como as reais em SQL). */
function montar(
  linhas: Linha[],
  extra: Pick<OpcoesSupabaseMock, "erros"> & { rpcErro?: string } = {},
) {
  const t = () => estado.sb!.tabelas;
  const linhaDe = (a: Args) =>
    t().professional_calendar_tokens!.find(
      (l) => l.professional_id === a.p_professional && l.provider === "google",
    );
  const comErro =
    (nome: string, f: (a: Args) => unknown) =>
    (a: unknown): unknown =>
      extra.rpcErro === nome
        ? { data: null, error: { message: "banco fora do ar" } }
        : f(a as Args);
  estado.sb = makeSupabaseMock(
    { professional_calendar_tokens: linhas, calendar_busy_blocks: periodos() },
    {
      gravar: true,
      erros: extra.erros,
      rpc: {
        brizu_marcar_desconectando_google: comErro("brizu_marcar_desconectando_google", (a) => {
          const l = linhaDe(a);
          if (!l || !mesma(l.refresh_token_enc, a.p_refresh_enc)) return false;
          l.state = "DISCONNECTING";
          return true;
        }),
        brizu_envios_google_em_voo: comErro("brizu_envios_google_em_voo", () =>
          estado.emVoo.length > 1 ? estado.emVoo.shift()! : estado.emVoo[0],
        ),
        brizu_cancelar_desconexao_google: comErro("brizu_cancelar_desconexao_google", (a) => {
          const l = linhaDe(a);
          if (l && mesma(l.refresh_token_enc, a.p_refresh_enc) && l.state === "DISCONNECTING")
            l.state = "CONNECTED";
          return null;
        }),
        brizu_desconectar_google: comErro("brizu_desconectar_google", (a) => {
          const l = linhaDe(a);
          if (l && !mesma(l.refresh_token_enc, a.p_refresh_enc)) {
            // mesma conta Google reconectada no meio: o acesso caiu com a revogação
            if (a.p_email && l.email && normal(l.email) === normal(a.p_email)) {
              l.state = "TOKEN_EXPIRED";
              l.error_message = "revogado_por_desconexao_simultanea";
            }
            return "mudou";
          }
          t().professional_calendar_tokens = t().professional_calendar_tokens!.filter(
            (x) => x !== l,
          );
          t().calendar_busy_blocks = t().calendar_busy_blocks!.filter(
            (b) =>
              b.professional_id !== a.p_professional ||
              !["GOOGLE", "google_sync"].includes(String(b.source)),
          );
          return "ok";
        }),
      },
    },
  );
}
const tabelas = () => estado.sb!.tabelas;
const linhaP1 = () =>
  tabelas().professional_calendar_tokens!.find((l) => l.professional_id === "p1");
const rpcs = () => estado.sb!.chamadasRpc.map((c) => c.nome);
const limpeza = () => estado.sb!.chamadasRpc.filter((c) => c.nome === "brizu_desconectar_google");

// a 1ª importação do módulo é lenta sob carga (vários segundos): aquecida aqui, com orçamento próprio,
// para nenhum caso estourar o limite de 5 s ao importá-lo dentro de si (o módulo só lê ambiente
// dentro das funções, então aquecer antes do beforeEach não muda o que os casos exercitam)
beforeAll(async () => {
  await import("@/lib/quest/google-calendar-api.server");
}, 60_000);

beforeEach(() => {
  estado.emVoo = [0];
  estado.aoDecifrar = null;
  montar([conexao(), conexaoP2()]);
});

function googleResponde(r: Response | Error, noMeio?: () => void) {
  const espiao = vi.fn(async (_url: string, _init?: { body?: string }) => {
    noMeio?.();
    if (r instanceof Error) throw r;
    return r;
  });
  vi.stubGlobal("fetch", espiao);
  return espiao;
}
const api = () => import("@/lib/quest/google-calendar-api.server");

describe("disconnectGoogleCalendar", () => {
  it("Google confirma: revoga o refresh token e limpa só a conexão lida", async () => {
    const espiao = googleResponde(new Response("", { status: 200 }));
    await (await api()).disconnectGoogleCalendar("p1");
    expect(String(espiao.mock.calls[0]![1]!.body)).toContain("token=claro-cifra-refresh");
    expect(limpeza().map((c) => c.args)).toEqual([
      { p_professional: "p1", p_refresh_enc: "cifra-refresh", p_email: null },
    ]);
    // a conexão e os períodos de p1 sumiram; os de p2 ficaram
    expect(tabelas().professional_calendar_tokens).toEqual([conexaoP2()]);
    expect(tabelas().calendar_busy_blocks!.map((b) => b.id)).toEqual(["b2", "b3"]);
    expect(rpcs()).toEqual([
      "brizu_marcar_desconectando_google",
      "brizu_envios_google_em_voo",
      "brizu_desconectar_google",
    ]);
  });

  it("barreira vem ANTES da revogação; se a conexão já mudou, não revoga nada", async () => {
    // reconectou outra conta entre a leitura e a barreira: a barreira não marca
    estado.aoDecifrar = () => {
      Object.assign(linhaP1()!, { refresh_token_enc: "cifra-nova" });
    };
    const espiao = googleResponde(new Response("", { status: 200 }));
    const g = await api();
    await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroConexaoGoogleMudou);
    expect(espiao).not.toHaveBeenCalled();
    expect(limpeza()).toHaveLength(0);
    expect(tabelas().calendar_busy_blocks).toEqual(periodos());
  });

  it("falha do banco ao marcar a barreira: não revoga nem apaga", async () => {
    montar([conexao()], { rpcErro: "brizu_marcar_desconectando_google" });
    const espiao = googleResponde(new Response("", { status: 200 }));
    const g = await api();
    await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroRevogacaoGoogle);
    expect(espiao).not.toHaveBeenCalled();
    expect(linhaP1()).toEqual(conexao());
  });

  it("erro ao ler a conexão: lança temporário sem tocar em nada", async () => {
    montar([conexao()], {
      erros: { "professional_calendar_tokens.select": { message: "banco fora do ar" } },
    });
    const espiao = googleResponde(new Response("", { status: 200 }));
    const g = await api();
    await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroTemporarioToken);
    expect(espiao).not.toHaveBeenCalled();
    expect(estado.sb!.chamadasRpc).toEqual([]);
  });

  it("espera os envios ao Google em andamento terminarem ANTES de revogar", async () => {
    estado.emVoo = [2, 1, 0];
    let esperasAntesDaRevogacao = 0;
    let estadoNaRevogacao: unknown;
    googleResponde(new Response("", { status: 200 }), () => {
      esperasAntesDaRevogacao = rpcs().filter((n) => n === "brizu_envios_google_em_voo").length;
      estadoNaRevogacao = linhaP1()?.state;
    });
    await (await api()).disconnectGoogleCalendar("p1");
    expect(esperasAntesDaRevogacao).toBe(3);
    // quando a revogação saiu, a conexão já estava marcada (nenhum envio novo)
    expect(estadoNaRevogacao).toBe("DISCONNECTING");
    expect(limpeza()).toHaveLength(1);
  });

  it("token já inválido no Google (400 invalid_token): pode limpar", async () => {
    googleResponde(new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 }));
    await (await api()).disconnectGoogleCalendar("p1");
    expect(limpeza()).toHaveLength(1);
    expect(linhaP1()).toBeUndefined();
  });

  for (const [nome, resposta] of [
    ["Google fora do ar (503)", new Response("", { status: 503 })],
    ["limite do Google (429)", new Response("", { status: 429 })],
    ["outra recusa (400 sem invalid_token)", new Response("{}", { status: 400 })],
    ["sem rede", new Error("rede")],
  ] as const) {
    it(`${nome}: NÃO apaga nada, desfaz a barreira e avisa para tentar de novo`, async () => {
      googleResponde(resposta);
      const g = await api();
      await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroRevogacaoGoogle);
      expect(limpeza()).toHaveLength(0);
      expect(rpcs()).toEqual([
        "brizu_marcar_desconectando_google",
        "brizu_envios_google_em_voo",
        "brizu_cancelar_desconexao_google",
      ]);
      // a conexão volta a funcionar como antes e os períodos continuam
      expect(tabelas().professional_calendar_tokens).toEqual([conexao(), conexaoP2()]);
      expect(tabelas().calendar_busy_blocks).toEqual(periodos());
    });
  }

  it("falha do banco ao esperar os envios: desfaz a barreira e não revoga", async () => {
    montar([conexao()], { rpcErro: "brizu_envios_google_em_voo" });
    const espiao = googleResponde(new Response("", { status: 200 }));
    const g = await api();
    await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroRevogacaoGoogle);
    expect(espiao).not.toHaveBeenCalled();
    expect(linhaP1()).toEqual(conexao());
  });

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
      montar([conexao(linha)]);
      const espiao = googleResponde(new Response("", { status: 200 }));
      const g = await api();
      await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroRevogacaoGoogle);
      expect(espiao).not.toHaveBeenCalled();
      expect(estado.sb!.chamadasRpc).toEqual([]);
      expect(linhaP1()).toEqual(conexao(linha));
    });
  }

  it("sem chave nenhuma: não há o que revogar no Google, limpa", async () => {
    montar([conexao({ refresh_token_enc: null, access_token_enc: null })]);
    const espiao = googleResponde(new Response("", { status: 200 }));
    await (await api()).disconnectGoogleCalendar("p1");
    expect(espiao).not.toHaveBeenCalled();
    expect(limpeza().map((c) => c.args)).toEqual([
      { p_professional: "p1", p_refresh_enc: null, p_email: null },
    ]);
    expect(linhaP1()).toBeUndefined();
  });

  it("já desconectado: repetir ainda limpa períodos que sobraram (só os dele)", async () => {
    montar([conexaoP2()]);
    const espiao = googleResponde(new Response("", { status: 200 }));
    await (await api()).disconnectGoogleCalendar("p1");
    expect(espiao).not.toHaveBeenCalled();
    expect(rpcs()).toEqual(["brizu_desconectar_google"]);
    expect(limpeza().map((c) => c.args)).toEqual([
      { p_professional: "p1", p_refresh_enc: null, p_email: null },
    ]);
    expect(tabelas().calendar_busy_blocks!.map((b) => b.id)).toEqual(["b2", "b3"]);
    expect(tabelas().professional_calendar_tokens).toEqual([conexaoP2()]);
  });

  it("reconectou outra conta no meio: erro claro, conexão nova intacta", async () => {
    const nova = conexao({ refresh_token_enc: "cifra-de-outra-conta", email: "b@gmail.com" });
    // a reconexão grava a conta nova enquanto o Google revoga a antiga
    googleResponde(new Response("", { status: 200 }), () => {
      Object.assign(linhaP1()!, nova);
    });
    const g = await api();
    await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroConexaoGoogleMudou);
    expect(linhaP1()).toEqual(nova);
    expect(tabelas().calendar_busy_blocks).toEqual(periodos());
  });

  it("mesma conta reconectada durante a revogação: erro claro, com o e-mail lido para o banco", async () => {
    // o que o SERVIDOR controla: manda a chave e o e-mail lidos e trata "mudou"
    // (o que o banco faz com a conexão nova é provado em
    // supabase/verificacoes/google-desconectar.sql, não aqui)
    montar([conexao({ email: "a@gmail.com" }), conexaoP2()]);
    googleResponde(new Response("", { status: 200 }), () => {
      Object.assign(linhaP1()!, { refresh_token_enc: "cifra-mesma-conta", email: "A@gmail.com" });
    });
    const g = await api();
    await expect(g.disconnectGoogleCalendar("p1")).rejects.toBeInstanceOf(g.ErroConexaoGoogleMudou);
    expect(limpeza().map((c) => c.args)).toEqual([
      { p_professional: "p1", p_refresh_enc: "cifra-refresh", p_email: "a@gmail.com" },
    ]);
    expect(linhaP1()).toMatchObject({ refresh_token_enc: "cifra-mesma-conta" });
    expect(tabelas().calendar_busy_blocks).toEqual(periodos());
  });

  it("mesma conta: o e-mail lido vai para o banco decidir a reconexão no meio", async () => {
    montar([conexao({ email: "a@gmail.com" })]);
    googleResponde(new Response("", { status: 200 }));
    await (await api()).disconnectGoogleCalendar("p1");
    expect(limpeza()[0]!.args).toEqual({
      p_professional: "p1",
      p_refresh_enc: "cifra-refresh",
      p_email: "a@gmail.com",
    });
  });

  it("falha do banco na limpeza: erro (nunca 'desconectado' sem apagar)", async () => {
    montar([conexao()], { rpcErro: "brizu_desconectar_google" });
    googleResponde(new Response("", { status: 200 }));
    await expect((await api()).disconnectGoogleCalendar("p1")).rejects.toThrow(
      /google_desconectar_falhou/,
    );
    expect(tabelas().calendar_busy_blocks).toEqual(periodos());
  });

  it("as duas telas mostram mensagem clara nos dois casos", () => {
    const rota = readFileSync(
      "src/routes/api/professionals/$professionalId/google-calendar/index.ts",
      "utf8",
    );
    expect(rota).toContain("GOOGLE_REVOKE_FAILED");
    expect(rota).toContain("GOOGLE_CONNECTION_CHANGED");
    const fn = readFileSync("src/lib/google/google-calendar.functions.ts", "utf8");
    expect(fn).toContain("O Google não confirmou a desconexão agora");
    expect(fn).toContain("Uma nova conta Google foi conectada enquanto desconectava");
  });
});
