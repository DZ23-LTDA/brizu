import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Conexão com o Google: a gravação é UMA função atômica do banco
 * (brizu_gravar_conexao_google, verificada em
 * supabase/verificacoes/google-tentativa-oauth.sql e
 * supabase/verificacoes/google-convite-aceite.sql, que rodam contra o
 * Postgres de verdade). Aqui confere-se que o SERVIDOR manda a tentativa
 * certa e trata cada resposta.
 *
 * Mock único do Supabase em modo estrito (correção 11): o convite é lido de
 * `google_connect_invites` pelos filtros reais. As funções do banco são
 * stand-ins que reproduzem, linha a linha, as regras de
 * supabase/migrations/20261124001310_brizu_google_tentativa.sql (uma
 * tentativa por profissional, consumida na gravação; validade de 1 h; e-mail
 * obrigatório; sem refresh token só a MESMA conta, sem diferenciar
 * maiúsculas/espaços; convite gasto só ao gravar). Elas NÃO substituem as
 * verificações SQL acima — só dão ao servidor respostas coerentes com o banco
 * para o teste conferir o que ficou nas tabelas.
 * As regras transacionais (atomicidade, travas, corridas) dessas funções são
 * provadas contra o Postgres de verdade pelos arquivos de supabase/verificacoes,
 * executados no job `banco-local` do CI (scripts/test-db-local.mjs).
 */
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  // resposta forçada da gravação (ex.: valor inesperado); null = regra do SQL
  respostaForcada: null as string | null,
  // outro clique aceitou o mesmo convite entre a leitura e o aceite
  outroCliqueAntes: false,
  // o aceite devolve outro profissional (convite trocado no banco)
  aceiteDeOutro: false,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/quest/secrets.server", () => ({
  decryptSecret: async (v: string | null) => v,
  encryptSecret: async (v: string) => `cifra-${v}`,
  generateInviteToken: () => "t",
  hashInviteToken: (t: string) => `hash-${t}`,
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

type Linha = Record<string, unknown>;
const convite = (extra: Linha = {}): Linha => ({
  id: "conv-1",
  token_hash: "hash-token-valido",
  professional_id: "p1",
  shop_id: "s1",
  status: "PENDING",
  expires_at: "2099-01-01T00:00:00Z",
  ...extra,
});
const conviteOutraLoja = (): Linha => ({
  ...convite(),
  id: "conv-9",
  token_hash: "hash-token-outra-loja",
  professional_id: "p9",
  shop_id: "s9",
});
const tentativa = (extra: Linha = {}): Linha => ({
  professional_id: "p1",
  nonce: "nonce-1",
  criada_em: new Date().toISOString(),
  convite_id: null,
  ...extra,
});
type ArgsGravar = {
  p_professional: string;
  p_nonce: string;
  p_access_enc: string;
  p_refresh_enc: string | null;
  p_expires_at: string | null;
  p_scope: string | null;
  p_email: string | null;
};
const normal = (v: unknown) => String(v).trim().toLowerCase();

function montar(
  extra: Pick<OpcoesSupabaseMock, "erros"> & {
    convites?: Linha[];
    conexoes?: Linha[];
    tentativas?: Linha[];
    rpcErro?: string;
  } = {},
) {
  const t = () => estado.sb!.tabelas;
  // INSERT ... ON CONFLICT (professional_id) DO UPDATE: uma tentativa por profissional
  const registrar = (professional: string, nonce: string, conviteId: unknown) => {
    t().google_oauth_tentativas = t().google_oauth_tentativas!.filter(
      (x) => x.professional_id !== professional,
    );
    t().google_oauth_tentativas!.push({
      professional_id: professional,
      nonce,
      criada_em: new Date().toISOString(),
      convite_id: conviteId,
    });
  };
  const comErro =
    (nome: string, f: (a: never) => unknown) =>
    (a: unknown): unknown =>
      extra.rpcErro === nome
        ? { data: null, error: { message: "banco fora do ar", code: "08006" } }
        : f(a as never);
  estado.sb = makeSupabaseMock(
    {
      google_connect_invites: extra.convites ?? [convite(), conviteOutraLoja()],
      google_oauth_tentativas: extra.tentativas ?? [tentativa()],
      professional_calendar_tokens: extra.conexoes ?? [],
    },
    {
      gravar: true,
      erros: extra.erros,
      rpc: {
        brizu_registrar_tentativa_google: comErro(
          "brizu_registrar_tentativa_google",
          (a: { p_professional: string; p_nonce: string }) => {
            registrar(a.p_professional, a.p_nonce, null);
            return null;
          },
        ),
        brizu_gravar_conexao_google: comErro("brizu_gravar_conexao_google", (a: ArgsGravar) => {
          if (estado.respostaForcada) return estado.respostaForcada;
          // consome a tentativa só se for a última e tiver menos de 1 hora
          const tent = t().google_oauth_tentativas!.find(
            (x) =>
              x.professional_id === a.p_professional &&
              x.nonce === a.p_nonce &&
              Date.parse(String(x.criada_em)) > Date.now() - 3600_000,
          );
          if (!tent) return "obsoleta";
          t().google_oauth_tentativas = t().google_oauth_tentativas!.filter((x) => x !== tent);
          if (!a.p_email || !a.p_email.trim()) return "sem_email";
          const atual = t().professional_calendar_tokens!.find(
            (x) => x.professional_id === a.p_professional && x.provider === "google",
          );
          let refresh = a.p_refresh_enc;
          if (refresh === null) {
            if (!atual || !atual.refresh_token_enc || !atual.email) return "sem_refresh_token";
            if (normal(atual.email) !== normal(a.p_email)) return "sem_refresh_token";
            refresh = String(atual.refresh_token_enc);
          }
          // convite gasto só agora (tem de continuar PENDING e dentro da validade)
          if (tent.convite_id) {
            const c = t().google_connect_invites!.find((x) => x.id === tent.convite_id);
            if (!c || c.status !== "PENDING" || Date.parse(String(c.expires_at)) <= Date.now())
              return "obsoleta";
            c.status = "USED";
          }
          const nova = {
            professional_id: a.p_professional,
            provider: "google",
            access_token_enc: a.p_access_enc,
            refresh_token_enc: refresh,
            expires_at: a.p_expires_at,
            scope: a.p_scope,
            email: a.p_email,
            state: "CONNECTED",
            error_message: null,
          };
          if (atual) Object.assign(atual, nova);
          else t().professional_calendar_tokens!.push(nova);
          return "ok";
        }),
        brizu_aceitar_convite_google: comErro(
          "brizu_aceitar_convite_google",
          (a: { p_token_hash: string; p_professional: string; p_nonce: string }) => {
            const c = t().google_connect_invites!.find((x) => x.token_hash === a.p_token_hash);
            if (c && estado.outroCliqueAntes) c.status = "USED";
            if (!c || c.status !== "PENDING" || c.professional_id !== a.p_professional) return null;
            if (Date.parse(String(c.expires_at)) < Date.now()) {
              c.status = "EXPIRED";
              return null;
            }
            registrar(a.p_professional, a.p_nonce, c.id);
            return estado.aceiteDeOutro ? "p9" : c.professional_id;
          },
        ),
      },
    },
  );
}
const tabelas = () => estado.sb!.tabelas;
const rpc = (nome: string) => estado.sb!.chamadasRpc.filter((c) => c.nome === nome);
const gravacoesNoConvite = () =>
  estado.sb!.chamadas.filter(
    (c) => c.tabela === "google_connect_invites" && c.operacao !== "select",
  );

const base = {
  professionalId: "p1",
  tentativa: "nonce-1",
  accessToken: "acesso",
  expiresIn: 3600,
  scope: "openid",
  email: "a@gmail.com",
};
const api = () => import("@/lib/quest/google-calendar-api.server");

beforeEach(() => {
  estado.respostaForcada = null;
  estado.outroCliqueAntes = false;
  estado.aceiteDeOutro = false;
  montar();
  process.env.GOOGLE_CLIENT_ID = "cliente";
  process.env.GOOGLE_CLIENT_SECRET = "segredo";
});

describe("conexão com o Google: só a última tentativa grava", () => {
  it("iniciar registra o nonce do state como a última tentativa", async () => {
    const g = await api();
    const state = await g.iniciarOAuthGoogle("pro", "p1");
    expect(rpc("brizu_registrar_tentativa_google").map((c) => c.args)).toEqual([
      { p_professional: "p1", p_nonce: state.split(".")[3] },
    ]);
    // uma tentativa por profissional: a nova substitui a anterior
    expect(tabelas().google_oauth_tentativas).toEqual([
      expect.objectContaining({
        professional_id: "p1",
        nonce: state.split(".")[3],
        convite_id: null,
      }),
    ]);
  });

  it("falha ao registrar a tentativa: não devolve state (nenhum OAuth solto)", async () => {
    montar({ rpcErro: "brizu_registrar_tentativa_google" });
    await expect((await api()).iniciarOAuthGoogle("pro", "p1")).rejects.toThrow(
      /google_oauth_tentativa_falhou/,
    );
  });

  it("grava pela função atômica com a tentativa e o refresh token cifrado", async () => {
    const g = await api();
    await g.storeGoogleTokens({ ...base, refreshToken: "novo" });
    expect(rpc("brizu_gravar_conexao_google")[0]!.args).toMatchObject({
      p_professional: "p1",
      p_nonce: "nonce-1",
      p_refresh_enc: "cifra-novo",
      p_access_enc: "cifra-acesso",
      p_scope: "openid",
      p_email: "a@gmail.com",
    });
    expect(tabelas().professional_calendar_tokens).toEqual([
      expect.objectContaining({
        professional_id: "p1",
        refresh_token_enc: "cifra-novo",
        access_token_enc: "cifra-acesso",
        state: "CONNECTED",
      }),
    ]);
    // o token em claro nunca vai ao banco
    expect(JSON.stringify(estado.sb!.chamadasRpc)).not.toMatch(/"acesso"|"novo"/);
  });

  it("sem refresh token novo manda nulo (o banco decide se é a mesma conta)", async () => {
    montar({
      conexoes: [
        {
          professional_id: "p1",
          provider: "google",
          email: "a@gmail.com",
          refresh_token_enc: "cifra-velho",
        },
      ],
    });
    const g = await api();
    await g.storeGoogleTokens({ ...base, refreshToken: null });
    expect(rpc("brizu_gravar_conexao_google")[0]!.args).toMatchObject({ p_refresh_enc: null });
    // mesma conta: a chave anterior continua valendo
    expect(tabelas().professional_calendar_tokens![0]).toMatchObject({
      refresh_token_enc: "cifra-velho",
      access_token_enc: "cifra-acesso",
    });
  });

  it("retorno de tentativa antiga é recusado (outra aba iniciou depois)", async () => {
    const g = await api();
    await g.iniciarOAuthGoogle("pro", "p1"); // a tentativa nova vira a última
    await expect(g.storeGoogleTokens({ ...base, refreshToken: "novo" })).rejects.toThrow(
      /obsoleta/,
    );
    expect(tabelas().professional_calendar_tokens).toEqual([]);
  });

  it("conta diferente sem refresh token é recusada (a conexão antiga fica)", async () => {
    const antiga = {
      professional_id: "p1",
      provider: "google",
      email: "outra@gmail.com",
      refresh_token_enc: "c-v",
    };
    montar({ conexoes: [{ ...antiga }] });
    const g = await api();
    await expect(g.storeGoogleTokens({ ...base, refreshToken: null })).rejects.toThrow(
      /sem_refresh_token/,
    );
    expect(tabelas().professional_calendar_tokens).toEqual([antiga]);
  });

  it("sem e-mail da conta: recusado (a tela pede conectar de novo)", async () => {
    await expect(
      (await api()).storeGoogleTokens({ ...base, email: null, refreshToken: "novo" }),
    ).rejects.toThrow(/sem_email/);
    expect(tabelas().professional_calendar_tokens).toEqual([]);
  });

  it("erro do banco ou resposta inesperada: falha do servidor (não pede reconectar)", async () => {
    montar({ rpcErro: "brizu_gravar_conexao_google" });
    const g = await api();
    await expect(g.storeGoogleTokens({ ...base, refreshToken: "novo" })).rejects.toThrow(
      "calendar_token_store_failed:08006",
    );
    montar();
    estado.respostaForcada = "talvez";
    await expect(g.storeGoogleTokens({ ...base, refreshToken: "novo" })).rejects.toThrow(
      "calendar_token_store_failed:resposta_inesperada",
    );
  });

  it("os retornos do Google mandam a tentativa e pedem reconectar quando recusado", () => {
    for (const arq of [
      "src/routes/auth/callback/google-calendar.ts",
      "src/routes/api/public/google-calendar/callback.ts",
    ]) {
      const s = readFileSync(arq, "utf8");
      expect(s).toContain('tentativa: state.split(".")[3]');
      expect(s).toContain('"reconsent"');
      expect(s).toContain("obsoleta");
    }
  });

  it("todo início de conexão registra a tentativa (nenhum state solto)", () => {
    for (const arq of [
      "src/lib/google-calendar.functions.ts",
      "src/routes/api/public/google-calendar/invite.ts",
      "src/routes/api/professionals/$professionalId/google-calendar/connect.ts",
    ]) {
      const s = readFileSync(arq, "utf8");
      // o convite registra a tentativa dentro do aceite atômico
      expect(
        s.includes("gcal.iniciarOAuthGoogle(") || s.includes("gcal.aceitarConviteGoogle("),
      ).toBe(true);
      expect(s).not.toContain("gcal.signOAuthState(");
    }
  });
});

describe("convite do Google", () => {
  it("aceita o convite e a tentativa numa transação só, com o nonce do state", async () => {
    const g = await api();
    const r = await g.aceitarConviteGoogle("token-valido");
    expect(r?.professionalId).toBe("p1");
    expect(rpc("brizu_aceitar_convite_google").map((c) => c.args)).toEqual([
      { p_token_hash: "hash-token-valido", p_professional: "p1", p_nonce: r!.state.split(".")[3] },
    ]);
    // a tentativa registrada é a do state devolvido: o retorno dela pode gravar
    expect(tabelas().google_oauth_tentativas).toEqual([
      expect.objectContaining({
        professional_id: "p1",
        nonce: r!.state.split(".")[3],
        convite_id: "conv-1",
      }),
    ]);
    // nada é gravado fora da transação; o convite não é gasto aqui
    expect(gravacoesNoConvite()).toEqual([]);
    expect(tabelas().google_connect_invites).toEqual([convite(), conviteOutraLoja()]);
    // a leitura é pelo hash do token (nunca o token em claro)
    expect(estado.sb!.chamadas[0]!.filtros).toContainEqual([
      "eq",
      "token_hash",
      "hash-token-valido",
    ]);
  });

  it("o token de um convite só abre o convite dele (nunca o de outra loja)", async () => {
    const r = await (await api()).aceitarConviteGoogle("token-outra-loja");
    expect(r?.professionalId).toBe("p9");
    expect(rpc("brizu_aceitar_convite_google")[0]!.args).toMatchObject({
      p_token_hash: "hash-token-outra-loja",
      p_professional: "p9",
    });
  });

  it("convite: o nonce do aceite é o que grava, e só então o convite é gasto", async () => {
    const g = await api();
    const r = await g.aceitarConviteGoogle("token-valido");
    expect(tabelas().google_connect_invites![0]!.status).toBe("PENDING");
    await g.storeGoogleTokens({ ...base, tentativa: r!.state.split(".")[3]!, refreshToken: "x" });
    expect(tabelas().google_connect_invites![0]!.status).toBe("USED");
    expect(tabelas().google_oauth_tentativas).toEqual([]);
    // o convite da outra loja não é tocado
    expect(tabelas().google_connect_invites![1]).toEqual(conviteOutraLoja());
  });

  it("outro clique já aceitou: devolve null (link usado)", async () => {
    estado.outroCliqueAntes = true;
    expect(await (await api()).aceitarConviteGoogle("token-valido")).toBeNull();
  });

  it("aceite devolve outro profissional: não abre o OAuth", async () => {
    estado.aceiteDeOutro = true;
    expect(await (await api()).aceitarConviteGoogle("token-valido")).toBeNull();
  });

  it.each([
    ["usado", { status: "USED" }],
    ["revogado", { status: "REVOKED" }],
  ])("convite %s: devolve null sem chegar ao aceite", async (_n, extra) => {
    montar({ convites: [convite(extra)] });
    expect(await (await api()).aceitarConviteGoogle("token-valido")).toBeNull();
    expect(rpc("brizu_aceitar_convite_google")).toEqual([]);
  });

  it("token desconhecido, vazio ou grande demais: null sem aceite", async () => {
    const g = await api();
    expect(await g.aceitarConviteGoogle("token-que-nao-existe")).toBeNull();
    expect(await g.aceitarConviteGoogle("")).toBeNull();
    expect(await g.aceitarConviteGoogle("x".repeat(201))).toBeNull();
    expect(estado.sb!.chamadasRpc).toEqual([]);
    // vazio e grande demais nem consultam o banco
    expect(estado.sb!.chamadas).toHaveLength(1);
  });

  it("falha do banco lança (a rota responde 503 e o link continua valendo)", async () => {
    montar({ rpcErro: "brizu_aceitar_convite_google" });
    const g = await api();
    await expect(g.aceitarConviteGoogle("token-valido")).rejects.toThrow(/aceite_falhou/);
    montar({ erros: { "google_connect_invites.select": { message: "banco fora do ar" } } });
    await expect(g.aceitarConviteGoogle("token-valido")).rejects.toThrow(/leitura_falhou/);
    expect(estado.sb!.chamadasRpc).toEqual([]);
    expect(tabelas().google_connect_invites).toEqual([convite(), conviteOutraLoja()]);
  });

  it("abrir o link (GET: prévia do WhatsApp, antivírus) NÃO gasta o convite", () => {
    const s = readFileSync("src/routes/api/public/google-calendar/invite.ts", "utf8");
    const get = s.slice(s.indexOf("GET: async"), s.indexOf("POST: async"));
    expect(get).not.toContain("aceitarConviteGoogle");
    expect(get).toContain('method="post"');
    const post = s.slice(s.indexOf("POST: async"));
    // o clique tem de vir da página do Brizu (Origin confiável)
    expect(post).toContain("gcal.origemGoogleConfiavel(origem) !== origem");
    // no-referrer faria o navegador mandar "Origin: null" e recusar o clique
    expect(s).not.toContain('"referrer-policy": "no-referrer"');
    expect(s).toContain("form-action 'self' https://accounts.google.com");
    expect(post.indexOf("origemGoogleConfiavel")).toBeLessThan(
      post.indexOf("aceitarConviteGoogle"),
    );
  });

  it("a rota do convite usa o aceite atômico", () => {
    const s = readFileSync("src/routes/api/public/google-calendar/invite.ts", "utf8");
    expect(s).toContain("gcal.aceitarConviteGoogle(token)");
  });

  it("confere a configuração do Google antes de gastar o convite de uso único", () => {
    const s = readFileSync("src/routes/api/public/google-calendar/invite.ts", "utf8");
    const conferir = s.indexOf("gcal.getGoogleEnv().clientId");
    const consumir = s.indexOf("gcal.aceitarConviteGoogle(token)");
    expect(conferir).toBeGreaterThan(0);
    expect(consumir).toBeGreaterThan(conferir);
  });
});

describe("recuperação de evento preso", () => {
  it("encerrar e repor é tudo ou nada (sem substituto, desfaz)", () => {
    const m = readFileSync("supabase/migrations/20261124001300_brizu_google_contatos.sql", "utf8");
    expect(m).toContain("brizu_contatos_substituto_nao_criado");
  });
});
