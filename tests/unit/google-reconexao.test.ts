import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Conexão com o Google: a gravação é UMA função atômica do banco
 * (brizu_gravar_conexao_google, verificada em
 * supabase/verificacoes/google-tentativa-oauth.sql). Aqui confere-se que o
 * servidor manda a tentativa certa e trata cada resposta.
 */
const estado = {
  chamadas: [] as { nome: string; args: Record<string, unknown> }[],
  resposta: "ok" as string,
  // convites: gravações feitas na tabela google_connect_invites
  gravacoesConvite: [] as Record<string, unknown>[],
  // resposta do aceite atômico do convite (null = outro clique já aceitou)
  aceite: "p1" as string | null,
  aceiteErro: false,
};

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        update: (v: Record<string, unknown>) => {
          estado.gravacoesConvite.push(v);
          return q;
        },
        maybeSingle: async () => ({
          data: {
            id: "conv-1",
            professional_id: "p1",
            shop_id: "s1",
            status: "PENDING",
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
          error: null,
        }),
      };
      return q;
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.chamadas.push({ nome, args });
      if (nome === "brizu_aceitar_convite_google")
        return estado.aceiteErro
          ? { data: null, error: { message: "banco fora do ar" } }
          : { data: estado.aceite, error: null };
      return { data: nome === "brizu_gravar_conexao_google" ? estado.resposta : null, error: null };
    },
  },
}));

vi.mock("@/lib/quest/secrets.server", () => ({
  decryptSecret: async (v: string | null) => v,
  encryptSecret: async (v: string) => `cifra-${v}`,
  generateInviteToken: () => "t",
  hashInviteToken: () => "h",
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

const base = {
  professionalId: "p1",
  tentativa: "nonce-1",
  accessToken: "acesso",
  expiresIn: 3600,
  scope: "openid",
  email: "a@gmail.com",
};

beforeEach(() => {
  estado.chamadas = [];
  estado.resposta = "ok";
  estado.gravacoesConvite = [];
  estado.aceite = "p1";
  estado.aceiteErro = false;
  process.env.GOOGLE_CLIENT_ID = "cliente";
  process.env.GOOGLE_CLIENT_SECRET = "segredo";
});

describe("conexão com o Google: só a última tentativa grava", () => {
  it("iniciar registra o nonce do state como a última tentativa", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    const state = await g.iniciarOAuthGoogle("pro", "p1");
    expect(estado.chamadas).toContainEqual({
      nome: "brizu_registrar_tentativa_google",
      args: { p_professional: "p1", p_nonce: state.split(".")[3] },
    });
  });

  it("grava pela função atômica com a tentativa e o refresh token cifrado", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    await g.storeGoogleTokens({ ...base, refreshToken: "novo" });
    const c = estado.chamadas.find((x) => x.nome === "brizu_gravar_conexao_google")!;
    expect(c.args).toMatchObject({
      p_professional: "p1",
      p_nonce: "nonce-1",
      p_refresh_enc: "cifra-novo",
      p_access_enc: "cifra-acesso",
    });
  });

  it("sem refresh token novo manda nulo (o banco decide se é a mesma conta)", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    await g.storeGoogleTokens({ ...base, refreshToken: null });
    const c = estado.chamadas.find((x) => x.nome === "brizu_gravar_conexao_google")!;
    expect(c.args.p_refresh_enc).toBeNull();
  });

  it("retorno de tentativa antiga é recusado", async () => {
    estado.resposta = "obsoleta";
    const g = await import("@/lib/quest/google-calendar-api.server");
    await expect(g.storeGoogleTokens({ ...base, refreshToken: "novo" })).rejects.toThrow(
      /obsoleta/,
    );
  });

  it("conta diferente sem refresh token é recusada", async () => {
    estado.resposta = "sem_refresh_token";
    const g = await import("@/lib/quest/google-calendar-api.server");
    await expect(g.storeGoogleTokens({ ...base, refreshToken: null })).rejects.toThrow(
      /sem_refresh_token/,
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
    const g = await import("@/lib/quest/google-calendar-api.server");
    const r = await g.aceitarConviteGoogle("token-valido");
    expect(r?.professionalId).toBe("p1");
    const c = estado.chamadas.find((x) => x.nome === "brizu_aceitar_convite_google")!;
    expect(c.args).toEqual({
      p_token_hash: "h",
      p_professional: "p1",
      p_nonce: r!.state.split(".")[3],
    });
    // nada é gravado fora da transação
    expect(estado.gravacoesConvite).toHaveLength(0);
  });

  it("outro clique já aceitou: devolve null (link usado)", async () => {
    estado.aceite = null;
    const g = await import("@/lib/quest/google-calendar-api.server");
    expect(await g.aceitarConviteGoogle("token-valido")).toBeNull();
  });

  it("falha do banco lança (a rota responde 503 e o link continua valendo)", async () => {
    estado.aceiteErro = true;
    const g = await import("@/lib/quest/google-calendar-api.server");
    await expect(g.aceitarConviteGoogle("token-valido")).rejects.toThrow(/aceite_falhou/);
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
