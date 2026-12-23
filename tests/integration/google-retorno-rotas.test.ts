import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Os dois retornos do OAuth do Google rodando de verdade (correção 11:
 * comportamento, não texto):
 *   - src/routes/auth/callback/google-calendar.ts (profissional logado)
 *   - src/routes/api/public/google-calendar/callback.ts (convite sem login)
 * A verificação do state é a REAL (assinatura HMAC com um segredo sintético,
 * validade de 10 min, nonce preso ao cookie deste navegador, nome do cookie por
 * fluxo, origem confiável): só a gravação no banco, a fila de Contatos, os
 * cookies, a troca do código (fetch) e a sincronização são simulados.
 * Confere-se: a tentativa vai junto (só a última grava), o retorno recusado
 * pede reconectar, os clientes antigos vão para a fila de Contatos depois de
 * gravar a conexão, e state forjado, vencido, de outro navegador ou mal formado
 * não troca o código nem grava. A reconferência de quem iniciou também é a REAL
 * (iniciadorAindaPodeConectar), sobre um banco simulado: só o próprio
 * profissional ou a gerência da loja dele grava; colega que é só membro, não.
 */
const g = vi.hoisted(() => ({
  store: vi.fn(),
  enfileirar: vi.fn(),
  getCookie: vi.fn(),
  deleteCookie: vi.fn(),
  fetch: vi.fn(),
  watch: vi.fn(),
  reconcile: vi.fn(),
  marcar: vi.fn(),
  /** banco simulado da reconferência: profissionais e quem é gerência de qual loja */
  banco: {
    profissionais: {} as Record<string, { id: string; shop_id: string; user_id: string | null }>,
    donos: new Set<string>(),
    gerentes: new Set<string>(),
    falhar: false,
    consultas: [] as string[],
  },
}));

vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@tanstack/react-start/server", () => ({
  getCookie: g.getCookie,
  deleteCookie: g.deleteCookie,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (tabela: string) => ({
      select: () => ({
        eq: (_coluna: string, id: string) => ({
          maybeSingle: async () => {
            g.banco.consultas.push(`${tabela}:${id}`);
            if (g.banco.falhar) return { data: null, error: { message: "banco fora" } };
            return { data: g.banco.profissionais[id] ?? null, error: null };
          },
        }),
      }),
    }),
    rpc: async (nome: string, args: { _shop_id: string; _user_id: string }) => {
      g.banco.consultas.push(`rpc:${nome}`);
      return {
        data:
          // is_shop_owner: dono/admin; is_shop_manager inclui o gerente (e não decide)
          (nome === "is_shop_owner" || nome === "is_shop_manager") &&
          (g.banco.donos.has(`${args._shop_id}:${args._user_id}`) ||
            (nome === "is_shop_manager" &&
              g.banco.gerentes.has(`${args._shop_id}:${args._user_id}`))),
        error: null,
      };
    },
  },
}));
vi.mock("@/lib/quest/google-calendar-api.server", async (original) => ({
  ...(await original<typeof import("@/lib/quest/google-calendar-api.server")>()),
  storeGoogleTokens: g.store,
  enfileirarContatosDaLoja: g.enfileirar,
  markGoogleCalendarSynced: g.marcar,
}));
vi.mock("@/lib/google/google-calendar.server", () => ({
  watchProfessionalCalendar: g.watch,
  reconcileCalendarEvents: g.reconcile,
}));

import { Route as Logado } from "@/routes/auth/callback/google-calendar";
import { Route as Convite } from "@/routes/api/public/google-calendar/callback";
import { nomeCookieOAuth, signOAuthState } from "@/lib/quest/google-calendar-api.server";
import { logger } from "@/lib/infra/logger";

/** tudo o que foi para o log nesta chamada, como texto */
const textoDoLog = () =>
  JSON.stringify(
    [logger.error, logger.warn, logger.info].map((f) => vi.mocked(f).mock.calls),
    (_k, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v),
  );
// coisas que parecem segredo dentro da resposta de erro do Google
const SEGREDOS_NO_ERRO = [
  "4/0AQSegredoDoCodigo",
  "ya29.token-vazado-no-erro",
  "1//refresh-vazado-no-erro",
  "maria.cliente@exemplo.invalid",
  "Bad Request for code",
];

type Handler = (c: { request: Request }) => Promise<Response>;
const get = (r: unknown) =>
  (r as { options: { server: { handlers: { GET: Handler } } } }).options.server.handlers.GET;
const ROTAS = [
  ["retorno logado", get(Logado), "/auth/callback/google-calendar"],
  ["retorno do convite", get(Convite), "/api/public/google-calendar/callback"],
] as const;

const SEGREDO = "segredo-sintetico";
/** o usuário do profissional p1 (ele mesmo conecta) */
const DONO_DA_AGENDA = "11111111-1111-4111-8111-111111111111";
/** colega da mesma loja: só membro */
const COLEGA = "22222222-2222-4222-8222-222222222222";
/** dono/admin da loja de p1 (is_shop_owner) */
const DONA = "33333333-3333-4333-8333-333333333333";
/** gerente da loja de p1: gerência, mas NÃO dono/admin */
const GERENTE = "44444444-4444-4444-8444-444444444444";
/** state real, assinado como o connect/convite assinam, para o profissional p1 */
const assinar = (
  tipo: "pro" | "invite" | "wiz" = "pro",
  ref = "p1",
  iniciador: string | undefined = DONO_DA_AGENDA,
) => {
  vi.stubEnv("GOOGLE_CLIENT_SECRET", SEGREDO);
  return signOAuthState(tipo, ref, tipo === "invite" ? undefined : iniciador);
};
const nonceDe = (state: string) => state.split(".")[3]!;
let STATE = "";
const chamar = (h: Handler, caminho: string, qs = `code=codigo&state=${STATE}`) =>
  h({ request: new Request(`https://brizu.example.invalid${caminho}?${qs}`) });
const motivo = (r: Response) => new URL(r.headers.get("location")!).searchParams.get("reason");
const gcal = (r: Response) => new URL(r.headers.get("location")!).searchParams.get("gcal");

beforeEach(() => {
  vi.stubEnv("GOOGLE_CLIENT_ID", "id-sintetico");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", SEGREDO);
  vi.stubEnv("GOOGLE_REDIRECT_URI", "");
  STATE = assinar();
  g.banco.profissionais = { p1: { id: "p1", shop_id: "loja-a", user_id: DONO_DA_AGENDA } };
  g.banco.donos = new Set([`loja-a:${DONA}`]);
  g.banco.gerentes = new Set([`loja-a:${GERENTE}`]);
  g.banco.falhar = false;
  g.banco.consultas = [];
  g.store.mockReset().mockResolvedValue(undefined);
  g.enfileirar.mockReset().mockResolvedValue(undefined);
  // o navegador devolve o cookie DESTE fluxo (nome derivado do nonce)
  g.getCookie
    .mockReset()
    .mockImplementation((nome: string) =>
      nome === nomeCookieOAuth(STATE) ? nonceDe(STATE) : undefined,
    );
  g.deleteCookie.mockReset();
  for (const f of [logger.error, logger.warn, logger.info]) vi.mocked(f).mockClear();
  g.watch.mockReset().mockResolvedValue({ ok: true });
  g.reconcile.mockReset().mockResolvedValue({ ok: true });
  g.marcar.mockReset().mockResolvedValue(undefined);
  g.fetch.mockReset().mockResolvedValue(
    new Response(
      JSON.stringify({
        access_token: "acesso-sintetico",
        refresh_token: "refresh-sintetico",
        expires_in: 3600,
        scope: "calendar contacts",
      }),
      { status: 200 },
    ),
  );
  vi.stubGlobal("fetch", g.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe.each(ROTAS)("%s", (_nome, handler, caminho) => {
  it("grava com a tentativa deste state e põe os clientes antigos na fila de Contatos", async () => {
    const r = await chamar(handler, caminho);
    expect(r.status).toBe(302);
    expect(gcal(r)).toBe("ok");
    expect(g.store).toHaveBeenCalledTimes(1);
    expect(g.store.mock.calls[0]![0]).toMatchObject({
      professionalId: "p1",
      tentativa: nonceDe(STATE),
      accessToken: "acesso-sintetico",
      refreshToken: "refresh-sintetico",
    });
    expect(g.enfileirar).toHaveBeenCalledWith("p1");
    // a fila só depois de a conexão estar gravada
    expect(g.store.mock.invocationCallOrder[0]).toBeLessThan(
      g.enfileirar.mock.invocationCallOrder[0]!,
    );
  });

  it.each([
    "calendar_token_store_failed:obsoleta",
    "calendar_token_store_failed:sem_refresh_token",
    "calendar_token_store_failed:sem_email",
  ])("conexão recusada (%s): pede reconectar e não enfileira", async (erro) => {
    g.store.mockRejectedValue(new Error(erro));
    const r = await chamar(handler, caminho);
    expect(gcal(r)).toBe("error");
    expect(motivo(r)).toBe("reconsent");
    expect(g.enfileirar).not.toHaveBeenCalled();
  });

  it("falha do banco ao gravar: erro db (não pede reconectar)", async () => {
    g.store.mockRejectedValue(new Error("calendar_token_store_failed:resposta_inesperada"));
    const r = await chamar(handler, caminho);
    expect(motivo(r)).toBe("db");
  });

  it("fila de Contatos falhando não derruba a conexão gravada", async () => {
    g.enfileirar.mockRejectedValue(new Error("fila fora"));
    const r = await chamar(handler, caminho);
    expect(gcal(r)).toBe("ok");
  });

  const forjados: Array<[string, () => string]> = [
    // assinado com outro segredo
    [
      "assinatura de outro segredo",
      () => {
        vi.stubEnv("GOOGLE_CLIENT_SECRET", "outro-segredo");
        const s = signOAuthState("pro", "p1", DONO_DA_AGENDA);
        vi.stubEnv("GOOGLE_CLIENT_SECRET", SEGREDO);
        return s;
      },
    ],
    // trocar o profissional invalida a assinatura
    ["profissional trocado", () => STATE.replace(".p1.", ".p2.")],
    // vencido: assinado há 11 minutos
    [
      "vencido (11 min)",
      () => {
        vi.useFakeTimers({ now: Date.now() - 11 * 60 * 1000, toFake: ["Date"] });
        const s = assinar();
        vi.useRealTimers();
        return s;
      },
    ],
    // trocar quem iniciou (colega se passando pelo dono da agenda) invalida a assinatura
    ["iniciador trocado", () => STATE.replace(DONO_DA_AGENDA, COLEGA)],
    ["mal formado (4 partes)", () => STATE.split(".").slice(0, 4).join(".")],
    // formato antigo, sem o campo de quem iniciou
    [
      "sem o campo de quem iniciou (5 partes)",
      () =>
        STATE.split(".")
          .filter((_p, i) => i !== 4)
          .join("."),
    ],
    // convite com usuário enfiado (o convite nunca tem iniciador)
    ["convite com iniciador", () => assinar("invite").replace(".-.", `.${COLEGA}.`)],
    ["nonce fora do formato", () => STATE.replace(nonceDe(STATE), "nonce-curto")],
  ];

  it.each(forjados)("state %s: não troca o código nem grava", async (_n, fazer) => {
    const forjado = fazer();
    g.getCookie.mockImplementation((nome: string) =>
      nome === nomeCookieOAuth(forjado) ? nonceDe(forjado) : undefined,
    );
    const r = await chamar(handler, caminho, `code=codigo&state=${encodeURIComponent(forjado)}`);
    expect(motivo(r)).toBe("invalid_state");
    expect(g.fetch).not.toHaveBeenCalled();
    expect(g.store).not.toHaveBeenCalled();
  });

  it("state válido mas o cookie é de OUTRA tentativa (outro navegador): recusa", async () => {
    const outra = assinar();
    g.getCookie.mockImplementation((nome: string) =>
      nome === nomeCookieOAuth(STATE) ? nonceDe(outra) : undefined,
    );
    const r = await chamar(handler, caminho);
    expect(motivo(r)).toBe("invalid_state");
    expect(g.fetch).not.toHaveBeenCalled();
    expect(g.store).not.toHaveBeenCalled();
  });

  const usarState = (novo: string) => {
    STATE = novo;
    g.getCookie.mockImplementation((nome: string) =>
      nome === nomeCookieOAuth(STATE) ? nonceDe(STATE) : undefined,
    );
  };

  it("colega da loja (só membro) que iniciou: recusa sem trocar o código nem gravar", async () => {
    usarState(assinar("pro", "p1", COLEGA));
    const r = await chamar(handler, caminho);
    expect(gcal(r)).toBe("error");
    expect(motivo(r)).toBe("forbidden");
    expect(g.fetch).not.toHaveBeenCalled();
    expect(g.store).not.toHaveBeenCalled();
    expect(g.banco.consultas).toEqual(["professionals:p1", "rpc:is_shop_owner"]);
  });

  it("gerente da loja que iniciou (gerência, não dono/admin): recusa sem trocar o código nem gravar", async () => {
    usarState(assinar("pro", "p1", GERENTE));
    const r = await chamar(handler, caminho);
    expect(motivo(r)).toBe("forbidden");
    expect(g.fetch).not.toHaveBeenCalled();
    expect(g.store).not.toHaveBeenCalled();
  });

  it("dono/admin da loja que iniciou (assistente): grava", async () => {
    usarState(assinar("wiz", "p1", DONA));
    const r = await chamar(handler, caminho);
    expect(gcal(r)).toBe("ok");
    expect(g.store).toHaveBeenCalledTimes(1);
  });

  it("quem iniciou deixou de ser dono/admin durante o consentimento: recusa", async () => {
    usarState(assinar("pro", "p1", DONA));
    g.banco.donos.clear();
    const r = await chamar(handler, caminho);
    expect(motivo(r)).toBe("forbidden");
    expect(g.store).not.toHaveBeenCalled();
  });

  it("deixou de ser dono/admin enquanto o Google trocava o código: reconfere antes de gravar e recusa", async () => {
    usarState(assinar("pro", "p1", DONA));
    const trocar = g.fetch.getMockImplementation();
    g.fetch.mockImplementation(async (...a: unknown[]) => {
      g.banco.donos.clear(); // retirado no meio da troca
      return trocar!(...a);
    });
    const r = await chamar(handler, caminho);
    expect(g.fetch).toHaveBeenCalledTimes(1);
    expect(motivo(r)).toBe("forbidden");
    expect(g.store).not.toHaveBeenCalled();
  });

  it("banco fora na reconferência: falha fechada, sem gravar", async () => {
    g.banco.falhar = true;
    const r = await chamar(handler, caminho);
    expect(motivo(r)).toBe("forbidden");
    expect(g.fetch).not.toHaveBeenCalled();
    expect(g.store).not.toHaveBeenCalled();
  });

  it("convite: não há usuário a reconferir e grava", async () => {
    usarState(assinar("invite"));
    const r = await chamar(handler, caminho);
    expect(gcal(r)).toBe("ok");
    expect(g.banco.consultas).toEqual([]);
  });

  it("state válido sem cookie nenhum: recusa", async () => {
    g.getCookie.mockReturnValue(undefined);
    const r = await chamar(handler, caminho);
    expect(motivo(r)).toBe("invalid_state");
    expect(g.store).not.toHaveBeenCalled();
  });

  it("cancelado no Google: apaga o cookie deste fluxo e não grava", async () => {
    const r = await chamar(handler, caminho, `error=access_denied&state=${STATE}`);
    expect(motivo(r)).toBe("access_denied");
    expect(g.deleteCookie).toHaveBeenCalledWith(nomeCookieOAuth(STATE), { path: "/" });
    expect(g.store).not.toHaveBeenCalled();
  });

  it.each([
    [
      "erro JSON com descrição, token, código e e-mail",
      JSON.stringify({
        error: "invalid_grant",
        error_description: `Bad Request for code ${SEGREDOS_NO_ERRO[0]} (maria.cliente@exemplo.invalid)`,
        access_token: SEGREDOS_NO_ERRO[1],
        refresh_token: SEGREDOS_NO_ERRO[2],
        login_hint: SEGREDOS_NO_ERRO[3],
      }),
      "invalid_grant",
    ],
    [
      "campo error com cara de dado",
      JSON.stringify({ error: SEGREDOS_NO_ERRO[3], code: SEGREDOS_NO_ERRO[0] }),
      "desconhecido",
    ],
    [
      "corpo que não é JSON",
      `Bad Request for code ${SEGREDOS_NO_ERRO.join(" ")}`,
      "corpo_ilegivel",
    ],
  ])(
    "Google recusa a troca (%s): o log leva só status, código e correlação",
    async (_n, corpo, codigo) => {
      g.fetch.mockResolvedValue(new Response(corpo, { status: 400 }));
      const r = await chamar(handler, caminho);
      expect(motivo(r)).toBe("token_exchange");
      expect(g.store).not.toHaveBeenCalled();
      const log = textoDoLog();
      for (const s of SEGREDOS_NO_ERRO) expect(log.includes(s), "segredo no log").toBe(false);
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
        "[gcal callback] token exchange failed",
        undefined,
        {
          extra: { status: 400, erro: codigo, correlacao: expect.stringMatching(/^[0-9a-f]{16}$/) },
        },
      );
      // o mesmo id de correlação do log vai para a tela (o suporte acha o registro)
      const registrado = vi.mocked(logger.error).mock.calls[0]![2] as {
        extra: { correlacao: string };
      };
      expect(new URL(r.headers.get("location")!).searchParams.get("ref")).toBe(
        registrado.extra.correlacao,
      );
      // nem a resposta ao navegador leva o corpo do Google
      expect(SEGREDOS_NO_ERRO.some((s) => r.headers.get("location")!.includes(s))).toBe(false);
    },
  );

  it("Google fora do ar na troca do código: erro google, sem gravar", async () => {
    g.fetch.mockRejectedValue(new Error("timeout"));
    const r = await chamar(handler, caminho);
    expect(motivo(r)).toBe("google");
    expect(g.store).not.toHaveBeenCalled();
  });
});
