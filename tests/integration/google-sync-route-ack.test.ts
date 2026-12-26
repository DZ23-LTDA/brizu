import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Sincronização manual do Google: só responde "sincronizado" depois de
 * gravar o recibo na MESMA conexão lida no início. Mock único do Supabase em
 * modo estrito (correção 11): a conexão é lida e o recibo é gravado de fato em
 * `professional_calendar_tokens` (leitura pelo módulo real do Google), então o
 * teste confere o que ficou na tabela em vez de qual método foi chamado.
 *
 * ESCOPO: comportamento da rota (recibo/ACK, estados transitórios). A camada
 * de auth-api (requireApiAuth, withIdempotency, assertPodeConectarGoogleDoProfissional) é
 * SIMULADA aqui de propósito. A mesma rota com essa camada REAL (chave exigida
 * e validada, claim/replay em idempotency_keys, falha ao gravar a resposta,
 * corrida com a mesma chave, 401/403) é testada em
 * tests/unit/google-agenda-rotas-idempotencia.test.ts; a autorização real
 * também no describe "assertPodeConectarGoogleDoProfissional (função real)" abaixo.
 */
const mocks = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  reconcile: vi.fn(),
  watch: vi.fn(),
  transitorias: [] as unknown[],
  autorizar: vi.fn(),
  // idempotência com memória: resposta definitiva gravada por escopo + chave
  idem: new Map<string, { status: number; body: unknown }>(),
  execucoes: 0,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return mocks.sb;
  },
}));
vi.mock("@/lib/google/google-calendar.server", () => ({
  reconcileCalendarEvents: mocks.reconcile,
  watchProfessionalCalendar: mocks.watch,
}));
vi.mock("@/lib/infra/secrets.server", () => ({
  decryptSecret: async (v: string | null) => v,
  encryptSecret: async (v: string) => v,
  generateInviteToken: () => ({ token: "t", tokenHash: "h" }),
  hashInviteToken: () => "h",
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));
vi.mock("@/lib/conta/auth-api.server", () => ({
  requireApiAuth: vi.fn().mockResolvedValue({ tenantId: "shop-a" }),
  assertPodeConectarGoogleDoProfissional: mocks.autorizar,
  withApiError: (handler: unknown) => handler,
  // como o real: resposta definitiva fica gravada e é repetida sem reexecutar;
  // a transitória não é gravada (repetir a mesma chave reavalia)
  withIdempotency: async (
    _ctx: unknown,
    request: Request,
    scope: string,
    handler: () => Promise<{ status: number; body: unknown; transitoria?: true }>,
  ) => {
    const chave = `${scope}|${request.headers.get("Idempotency-Key")}`;
    const gravada = mocks.idem.get(chave);
    if (gravada) return Response.json(gravada.body, { status: gravada.status });
    mocks.execucoes++;
    const result = await handler();
    if (result.transitoria) mocks.transitorias.push(result.body);
    else mocks.idem.set(chave, { status: result.status, body: result.body });
    return Response.json(result.body, { status: result.status });
  },
}));
import { Route } from "../../src/routes/api/professionals/$professionalId/google-calendar/sync";
const post = (
  Route.options.server as unknown as {
    handlers: {
      POST: (input: { request: Request; params: { professionalId: string } }) => Promise<Response>;
    };
  }
).handlers.POST;
let pedidos = 0;
// cada chamada usa uma chave nova, salvo quando o teste repete a mesma
const execute = (chave = `k-${++pedidos}`, professionalId = "pro-a") =>
  post({
    request: new Request(
      `http://qa.invalid/api/professionals/${professionalId}/google-calendar/sync`,
      { method: "POST", headers: { "Idempotency-Key": chave } },
    ),
    params: { professionalId },
  });

type Linha = Record<string, unknown>;
const conexaoA = (extra: Linha = {}): Linha => ({
  professional_id: "pro-a",
  provider: "google",
  state: "CONNECTED",
  refresh_token_enc: "cifra-a",
  last_synced_at: null,
  error_message: "falha antiga",
  email: "a@gmail.com",
  calendar_id: "primary",
  gcal_channel_id: null,
  gcal_expiration: null,
  ...extra,
});
// outro profissional ligado à MESMA conta Google (mesma chave): o recibo de
// pro-a nunca pode marcá-lo (prova o filtro por profissional)
const conexaoB = (): Linha => ({ ...conexaoA(), professional_id: "pro-b", error_message: "b" });

function montar(linhas: Linha[], extra: Pick<OpcoesSupabaseMock, "erros" | "vazios"> = {}) {
  mocks.sb = makeSupabaseMock({ professional_calendar_tokens: linhas }, { gravar: true, ...extra });
}
const tabela = () => mocks.sb!.tabelas.professional_calendar_tokens!;
const linhaDe = (id: string) => tabela().find((l) => l.professional_id === id);
const gravacoes = () => mocks.sb!.chamadas.filter((c) => c.operacao !== "select");
/** Nada escrito: nenhuma gravação em tabela nem função do banco chamada. */
const semEscrita = () => {
  expect(gravacoes()).toEqual([]);
  expect(mocks.sb!.chamadasRpc).toEqual([]);
};
/** Muda a conexão no banco enquanto a sincronização está em andamento. */
const mudarConexao = (mudanca: Linha) => () => {
  Object.assign(linhaDe("pro-a")!, mudanca);
};

beforeEach(() => {
  vi.clearAllMocks();
  // nenhum caminho da rota pode ir à rede de verdade (o Google é simulado acima)
  vi.stubGlobal("fetch", async () => {
    throw new Error("teste: rede real proibida");
  });
  mocks.reconcile.mockResolvedValue({ ok: true, count: 1 });
  mocks.watch.mockResolvedValue({ ok: true });
  mocks.transitorias = [];
  mocks.idem.clear();
  mocks.execucoes = 0;
  mocks.autorizar.mockReset().mockResolvedValue(undefined);
  montar([conexaoA(), conexaoB()]);
});

describe("manual Google sync acknowledges only confirmed work", () => {
  it("registers the channel first and does not mark connected after incomplete reconciliation", async () => {
    mocks.reconcile.mockResolvedValue({ ok: false, count: 0 });
    const response = await execute();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "SYNC_INCOMPLETE" } });
    expect(mocks.watch).toHaveBeenCalled();
    semEscrita();
    expect(tabela()).toEqual([conexaoA(), conexaoB()]);
  });

  it("does not reread or mark connected after an unconfirmed watch", async () => {
    mocks.watch.mockResolvedValue({ ok: false });
    const response = await execute();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "WATCH_UNCONFIRMED" } });
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(tabela()).toEqual([conexaoA(), conexaoB()]);
  });

  it.each([
    ["erro do banco", { erros: { "professional_calendar_tokens.update": { message: "x" } } }],
    ["ACK vazio (RLS barrou em silêncio)", { vazios: ["professional_calendar_tokens.update"] }],
  ] as const)("rejects the final state ACK: %s", async (_n, extra) => {
    montar([conexaoA(), conexaoB()], extra);
    const response = await execute();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "SYNC_STATE_UNCONFIRMED" } });
    expect(mocks.transitorias).toHaveLength(1);
    expect(tabela()).toEqual([conexaoA(), conexaoB()]);
  });

  it("rejects the final state ACK que devolve a linha de OUTRO profissional", async () => {
    // defesa em profundidade da rota: mesmo que o banco devolva no recibo uma
    // linha que não é do profissional pedido, a sincronização não é confirmada
    const sb = mocks.sb!;
    const from = sb.from.bind(sb);
    sb.from = ((tabelaNome: string) => {
      const b = from(tabelaNome) as unknown as Record<string, (...a: unknown[]) => unknown>;
      if (tabelaNome !== "professional_calendar_tokens") return b;
      const update = b.update!.bind(b);
      b.update = (...a: unknown[]) => {
        const q = update(...a) as Record<string, unknown>;
        q.maybeSingle = async () => ({ data: { professional_id: "pro-b" }, error: null });
        return q;
      };
      return b;
    }) as typeof sb.from;
    const response = await execute();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "SYNC_STATE_UNCONFIRMED" } });
    expect(mocks.transitorias).toHaveLength(1);
  });

  it("reconectou OUTRA conta durante a releitura: o recibo não marca a conexão nova", async () => {
    mocks.reconcile.mockImplementation(async () => {
      mudarConexao({ refresh_token_enc: "cifra-nova", error_message: "nova" })();
      return { ok: true, count: 1 };
    });
    const response = await execute();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "SYNC_STATE_UNCONFIRMED" } });
    expect(linhaDe("pro-a")).toEqual(
      conexaoA({ refresh_token_enc: "cifra-nova", error_message: "nova" }),
    );
  });

  it("clicou em Desconectar durante a releitura: não reabre a conexão (fica DISCONNECTING)", async () => {
    mocks.reconcile.mockImplementation(async () => {
      mudarConexao({ state: "DISCONNECTING" })();
      return { ok: true, count: 1 };
    });
    const response = await execute();
    expect(response.status).toBe(503);
    expect(linhaDe("pro-a")).toEqual(conexaoA({ state: "DISCONNECTING" }));
  });

  it("returns success only after reconciliation, watch and persisted state (só na conexão lida)", async () => {
    const response = await execute();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: { professionalId: "pro-a", state: "CONNECTED", errorMessage: null },
    });
    const a = linhaDe("pro-a")!;
    expect(a.state).toBe("CONNECTED");
    expect(a.error_message).toBeNull();
    expect(Date.parse(String(a.last_synced_at))).toBeGreaterThan(Date.now() - 60_000);
    // o outro profissional da mesma conta Google não é tocado
    expect(linhaDe("pro-b")).toEqual(conexaoB());
    expect(gravacoes()).toHaveLength(1);
    expect(gravacoes()[0]!.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "professional_id", "pro-a"],
        ["eq", "provider", "google"],
        ["eq", "refresh_token_enc", "cifra-a"],
        ["neq", "state", "DISCONNECTING"],
      ]),
    );
  });

  it("conexão sem refresh token: o recibo exige que continue sem (IS NULL)", async () => {
    montar([conexaoA({ refresh_token_enc: null }), conexaoB()]);
    expect((await execute()).status).toBe(200);
    expect(linhaDe("pro-a")!.error_message).toBeNull();
    expect(gravacoes()[0]!.filtros).toContainEqual(["is", "refresh_token_enc", null]);
    // reconectou no meio (agora com chave): não marca a conexão nova
    montar([conexaoA({ refresh_token_enc: null }), conexaoB()]);
    mocks.reconcile.mockImplementation(async () => {
      mudarConexao({ refresh_token_enc: "cifra-nova" })();
      return { ok: true, count: 1 };
    });
    expect((await execute()).status).toBe(503);
    expect(linhaDe("pro-a")).toEqual(conexaoA({ refresh_token_enc: "cifra-nova" }));
  });

  it("outra releitura em andamento: 409 transitório, sem marcar sincronizado", async () => {
    mocks.reconcile.mockResolvedValue({ ok: false, count: 0, adiada: true });
    const response = await execute();
    expect(response.status).toBe(409);
    semEscrita();
    // não fica gravado na idempotência: repetir com a mesma chave reavalia
    expect(mocks.transitorias).toHaveLength(1);
  });

  it("releitura pendente: registra o canal, mas não marca sincronizado", async () => {
    mocks.reconcile.mockResolvedValue({ ok: true, count: 1, pendente: true });
    const response = await execute();
    expect(response.status).toBe(409);
    expect(mocks.watch).toHaveBeenCalled();
    semEscrita();
    expect(mocks.transitorias).toHaveLength(1);
  });

  it("canal em dia (vence em mais de 48 h): não troca o canal a cada clique", async () => {
    montar([
      conexaoA({
        gcal_channel_id: "dz23-atual",
        gcal_expiration: new Date(Date.now() + 5 * 86400_000).toISOString(),
      }),
    ]);
    const response = await execute();
    expect(response.status).toBe(200);
    expect(mocks.watch).not.toHaveBeenCalled();
    expect(mocks.reconcile).toHaveBeenCalled();
  });

  it("canal vencendo em menos de 48 h: troca o canal antes de reler", async () => {
    montar([
      conexaoA({
        gcal_channel_id: "dz23-velho",
        gcal_expiration: new Date(Date.now() + 3600_000).toISOString(),
      }),
    ]);
    expect((await execute()).status).toBe(200);
    expect(mocks.watch).toHaveBeenCalledWith("pro-a");
    expect(mocks.watch.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.reconcile.mock.invocationCallOrder[0]!,
    );
  });

  it("sem Google conectado (só a linha de outro profissional): 409 transitório, nada sai", async () => {
    montar([conexaoB()]);
    const response = await execute();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "NOT_CONFIGURED" } });
    expect(mocks.watch).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.transitorias).toHaveLength(1);
    expect(tabela()).toEqual([conexaoB()]);
  });

  it("desconexão já em andamento: 409 transitório, nada vai ao Google", async () => {
    montar([conexaoA({ state: "DISCONNECTING" })]);
    const response = await execute();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "DISCONNECTING" } });
    expect(mocks.watch).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
    semEscrita();
  });

  it("token vencido no meio: 409 TOKEN_EXPIRED transitório, sem recibo", async () => {
    mocks.reconcile.mockRejectedValue(new Error("TOKEN_EXPIRED"));
    const response = await execute();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "TOKEN_EXPIRED" } });
    semEscrita();
  });

  // Prova só a ORDEM na rota (a autorização roda antes de qualquer leitura ou
  // ida ao Google). A regra da autorização em si (dono, membro, outra loja) é
  // provada com a função REAL no describe "assertPodeConectarGoogleDoProfissional" abaixo.
  it("autorização recusada: a rota para antes de ler a conexão ou ir ao Google", async () => {
    mocks.autorizar.mockRejectedValue(new Error("FORBIDDEN"));
    await expect(execute("k-x", "pro-b")).rejects.toThrow("FORBIDDEN");
    expect(mocks.autorizar).toHaveBeenCalledWith({ tenantId: "shop-a" }, "pro-b");
    expect(mocks.execucoes).toBe(0);
    expect(mocks.watch).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.sb!.chamadas).toEqual([]);
    expect(tabela()).toEqual([conexaoA(), conexaoB()]);
  });

  it("mesma chave depois do sucesso: repete a resposta sem sincronizar de novo", async () => {
    expect((await execute("k-1")).status).toBe(200);
    const sincronizadoEm = linhaDe("pro-a")!.last_synced_at;
    const repetida = await execute("k-1");
    expect(repetida.status).toBe(200);
    expect(await repetida.json()).toMatchObject({ ok: true, data: { state: "CONNECTED" } });
    expect(mocks.execucoes).toBe(1);
    expect(mocks.reconcile).toHaveBeenCalledTimes(1);
    expect(gravacoes()).toHaveLength(1);
    expect(linhaDe("pro-a")!.last_synced_at).toBe(sincronizadoEm);
  });

  it("mesma chave depois de falha transitória: reexecuta e só então grava", async () => {
    mocks.reconcile.mockResolvedValueOnce({ ok: false, count: 0 });
    expect((await execute("k-2")).status).toBe(503);
    expect(gravacoes()).toEqual([]);
    expect((await execute("k-2")).status).toBe(200);
    expect(mocks.execucoes).toBe(2);
    expect(gravacoes()).toHaveLength(1);
  });

  it("maps transport failure to retryable sanitized response", async () => {
    mocks.watch.mockRejectedValue(new Error("synthetic-provider-sensitive-detail"));
    const response = await execute();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("sensitive");
    semEscrita();
  });
});

/*
 * A autorização REAL (sem o mock da rota acima): quem pode sincronizar a agenda
 * de um profissional. O banco do usuário (RLS) é o mock único; a loja de cada
 * profissional vem da tabela, e a pertinência à loja vem da função do banco.
 */
describe("assertPodeConectarGoogleDoProfissional (função real)", () => {
  const USUARIO = "11111111-1111-4111-8111-111111111111";
  const PRO_PROPRIO = "22222222-2222-4222-8222-222222222222"; // o próprio usuário
  const PRO_DA_LOJA = "33333333-3333-4333-8333-333333333333"; // loja onde ele é membro
  const PRO_OUTRA_LOJA = "44444444-4444-4444-8444-444444444444";
  const INEXISTENTE = "55555555-5555-4555-8555-555555555555";

  async function autorizacaoReal() {
    const real = await vi.importActual<typeof import("@/lib/conta/auth-api.server")>(
      "@/lib/conta/auth-api.server",
    );
    return real.assertPodeConectarGoogleDoProfissional;
  }

  // O módulo real (e o que ele importa) é carregado UMA vez, aqui, com prazo
  // próprio: a carga a frio leva ~3 s isolada e passava de 5 s com a suíte
  // cheia, sempre no primeiro teste do bloco, que pagava a carga dentro do
  // cronômetro dele. Cada teste mede só a regra de autorização (~10 ms).
  let autorizar: Awaited<ReturnType<typeof autorizacaoReal>>;
  beforeAll(async () => {
    autorizar = await autorizacaoReal();
  }, 30_000);
  function contexto({ donaOuAdmin = false, gerente = false } = {}) {
    const banco = makeSupabaseMock(
      {
        professionals: [
          { id: PRO_PROPRIO, shop_id: "loja-a", user_id: USUARIO },
          { id: PRO_DA_LOJA, shop_id: "loja-a", user_id: null },
          { id: PRO_OUTRA_LOJA, shop_id: "loja-b", user_id: "outro-usuario" },
        ],
      },
      {
        gravar: true,
        rpc: {
          // membro de qualquer papel da loja-a...
          is_shop_member: (args) => {
            const a = args as { _shop_id: string; _user_id: string };
            return a._shop_id === "loja-a" && a._user_id === USUARIO;
          },
          // ...da gerência (dono/admin/gerente) quando o caso diz: NÃO decide
          is_shop_manager: (args) => {
            const a = args as { _shop_id: string; _user_id: string };
            return (donaOuAdmin || gerente) && a._shop_id === "loja-a" && a._user_id === USUARIO;
          },
          // ...e dono/admin (is_shop_owner): a regra de quem conecta o Google
          is_shop_owner: (args) => {
            const a = args as { _shop_id: string; _user_id: string };
            return donaOuAdmin && a._shop_id === "loja-a" && a._user_id === USUARIO;
          },
        },
      },
    );
    const ctx = { userId: USUARIO, claims: {}, supabase: banco, admin: banco };
    return {
      banco,
      ctx: ctx as unknown as Parameters<Awaited<ReturnType<typeof autorizacaoReal>>>[0],
    };
  }
  const semGravar = (banco: ReturnType<typeof makeSupabaseMock>) =>
    expect(banco.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);

  it("o próprio profissional pode", async () => {
    const { banco, ctx } = contexto();
    await expect(autorizar(ctx, PRO_PROPRIO)).resolves.toMatchObject({ id: PRO_PROPRIO });
    semGravar(banco);
  });

  it("colega da loja (só membro): 403, sem gravar", async () => {
    // conectar o Google dele à agenda de outro levaria os clientes do colega
    // para a conta Google de quem conectou
    const { banco, ctx } = contexto();
    await expect(autorizar(ctx, PRO_DA_LOJA)).rejects.toMatchObject({ status: 403 });
    expect(banco.chamadasRpc).toEqual([expect.objectContaining({ nome: "is_shop_owner" })]);
    semGravar(banco);
  });

  it("gerente da loja (gerência, não dono/admin): 403, sem gravar", async () => {
    // conectar leva nome e telefone dos clientes para a conta Google pessoal
    const { banco, ctx } = contexto({ gerente: true });
    await expect(autorizar(ctx, PRO_DA_LOJA)).rejects.toMatchObject({ status: 403 });
    semGravar(banco);
  });

  it("dono/admin da loja do profissional pode", async () => {
    const { banco, ctx } = contexto({ donaOuAdmin: true });
    await expect(autorizar(ctx, PRO_DA_LOJA)).resolves.toMatchObject({ shop_id: "loja-a" });
    expect(banco.chamadasRpc).toEqual([expect.objectContaining({ nome: "is_shop_owner" })]);
  });

  it("profissional de OUTRA loja: 403, perguntando pela loja DELE (não pela do usuário)", async () => {
    const { banco, ctx } = contexto();
    await expect(autorizar(ctx, PRO_OUTRA_LOJA)).rejects.toMatchObject({ status: 403 });
    expect(JSON.stringify(banco.chamadasRpc)).toContain("loja-b");
    semGravar(banco);
  });

  it("profissional que não existe (ou que a RLS esconde): 403", async () => {
    const { banco, ctx } = contexto();
    await expect(autorizar(ctx, INEXISTENTE)).rejects.toMatchObject({ status: 403 });
    expect(banco.chamadasRpc).toEqual([]);
  });

  it("id que não é UUID: 400 sem consultar o banco", async () => {
    const { banco, ctx } = contexto();
    await expect(autorizar(ctx, "pro-b")).rejects.toMatchObject({ status: 400 });
    expect(banco.chamadas).toEqual([]);
  });
});
