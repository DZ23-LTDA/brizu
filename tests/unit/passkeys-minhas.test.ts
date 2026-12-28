/**
 * R111 — minhas passkeys: listar, remover e cadastrar, pelo servidor
 * (src/lib/conta/passkeys.functions.ts), com o mock único do Supabase em modo
 * estrito. Sempre há passkeys de OUTRA conta (user-2) ao lado: uma conta só vê
 * e remove as próprias. O bloqueio do navegador direto na tabela (token
 * roubado) é provado no banco: tests/sql/passkeys-so-servidor.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  /** resposta do limitador por chave; "falha" = o limitador lança */
  limite: {} as Record<string, boolean | "falha">,
  chavesDeLimite: [] as string[],
  verificar: null as null | ((a: unknown) => unknown),
  opcoesGeradas: [] as unknown[],
  opcoesDeLogin: [] as unknown[],
  /** resultado da conferência da assinatura no login */
  assinaturaOk: true,
  /** o aparelho assinou sem pedir digital, rosto nem PIN */
  semConfirmarPessoa: false,
  /** contas do Auth (e-mail e confirmação), lidas por getUserById */
  usuarios: {} as Record<string, { email?: string; email_confirmed_at?: string | null }>,
  /** resposta do GoTrue ao pedido do código */
  envio: "enviado" as "enviado" | "limite" | "falha",
  enviados: [] as string[],
  /** código que o GoTrue aceita para cada conta */
  codigoCerto: "123456",
  conferidos: [] as Array<[string, string, string]>,
  avisos: [] as Array<[string, string | null]>,
  /** o provedor de e-mail nunca responde */
  avisoPendura: false,
  /** sessões abertas no servidor para quem provou a chave: [token_hash, conta] */
  sessoes: [] as Array<[string, string]>,
  sessaoAbre: true,
  opcoesDeConferencia: [] as Array<Record<string, unknown>>,
}));

// createServerFn de mentira: devolve o handler com a validação e guarda os middlewares
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    let mws: unknown[] = [];
    const b = {
      middleware: (lista: unknown[]) => {
        mws = lista;
        return b;
      },
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler: (h: (a: { data: unknown; context: unknown }) => unknown) => {
        const fn = async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context });
        return Object.assign(fn, { middlewares: mws });
      },
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => new Request("https://brizu.com.br/x"),
}));
const exigeLogin = vi.hoisted(() => ({ nome: "requireSupabaseAuth" }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: exigeLogin }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  getClientIp: () => "203.0.113.9",
  checkRateLimit: async (chave: string) => {
    m.chavesDeLimite.push(chave);
    const r = Object.entries(m.limite).find(([prefixo]) => chave.startsWith(prefixo))?.[1];
    if (r === "falha") throw new Error("banco fora");
    return { allowed: r !== false, count: 1, retryAfter: 0 };
  },
}));
vi.mock("@/lib/conta/passkeys-codigo.server", () => ({
  enviarCodigoDaPasskey: async (email: string) => {
    m.enviados.push(email);
    return m.envio;
  },
  conferirCodigoDaPasskey: async (email: string, codigo: string, userId: string) => {
    m.conferidos.push([email, codigo, userId]);
    if (codigo === "429429") return "limite";
    if (codigo === "500500") return "falha";
    return codigo === m.codigoCerto ? "valido" : "invalido";
  },
  abrirSessaoDaChave: async (tokenHash: string, userId: string) => {
    m.sessoes.push([tokenHash, userId]);
    return m.sessaoAbre ? { access_token: "acesso", refresh_token: "renovacao" } : null;
  },
}));
vi.mock("@/lib/conta/passkeys-aviso.server", () => ({
  avisarPasskeyNova: async (email: string, nome: string | null) => {
    m.avisos.push([email, nome]);
    if (m.avisoPendura) await new Promise(() => {});
  },
}));
vi.mock("@simplewebauthn/server", () => ({
  generateRegistrationOptions: async (o: unknown) => {
    m.opcoesGeradas.push(o);
    return { challenge: "desafio-novo", rp: { name: "Brizu" } };
  },
  verifyRegistrationResponse: async (a: Record<string, unknown>) => {
    m.opcoesDeConferencia.push(a);
    return m.verificar!(a);
  },
  generateAuthenticationOptions: async (o: unknown) => {
    m.opcoesDeLogin.push(o);
    return { challenge: "desafio-login" };
  },
  verifyAuthenticationResponse: async (a: Record<string, unknown>) => {
    m.opcoesDeConferencia.push(a);
    if (m.semConfirmarPessoa) throw new Error("User verification required");
    return { verified: m.assinaturaOk, authenticationInfo: { newCounter: 1 } };
  },
}));

import {
  beginPasskeyAuthentication,
  beginPasskeyRegistration,
  pedirCodigoDaPasskey,
  deleteMyPasskey,
  finishPasskeyAuthentication,
  finishPasskeyRegistration,
  limparNomeDoAparelho,
  listMyPasskeys,
  MAX_PASSKEYS_POR_CONTA,
  PRAZO_DO_AVISO_MS,
} from "@/lib/conta/passkeys.functions";

const CHAVE_DESCONHECIDA =
  "Esta chave de acesso não está em nenhuma conta. Entre com a senha e cadastre de novo.";
const CHAVE_RECUSADA =
  "Este aparelho não confirmou que é você. Use digital, rosto ou PIN, ou entre com a senha.";

type Chamada = (a: { data?: unknown; context?: unknown }) => Promise<unknown>;
const agora = () => Math.floor(Date.now() / 1000);
const SESSAO = "99999999-9999-4999-8999-999999999999";
const ctx = (
  userId = "user-1",
  loginHaSegundos = 60,
  email: string | null = "dona@exemplo.com.br",
) => ({
  userId,
  claims: {
    ...(email ? { email } : {}),
    amr: [{ method: "otp", timestamp: agora() - loginHaSegundos }],
    session_id: SESSAO,
  },
});
const chamar = (fn: unknown, data: unknown, context: unknown = ctx()) =>
  (fn as Chamada)({ data, context });

const ID_DA_DONA = "11111111-1111-4111-8111-111111111111";
const ID_DA_DONA_2 = "22222222-2222-4222-8222-222222222222";
const ID_DA_OUTRA = "33333333-3333-4333-8333-333333333333";
const ID_INEXISTENTE = "44444444-4444-4444-8444-444444444444";

const daqui = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

type Extra = Parameters<typeof makeSupabaseMock>[1];
function montar(passkeys?: Record<string, unknown>[], extra: Extra = {}) {
  m.sb = makeSupabaseMock(
    {
      user_passkeys: passkeys ?? [
        {
          id: ID_DA_DONA,
          user_id: "user-1",
          credential_id: "cred-dona-1",
          public_key: "pk1",
          counter: 0,
          transports: ["internal", "hybrid"],
          device_name: "iPhone",
          created_at: "2026-12-01T10:00:00Z",
          last_used_at: "2026-12-10T08:00:00Z",
        },
        {
          id: ID_DA_DONA_2,
          user_id: "user-1",
          credential_id: "cred-dona-2",
          public_key: "pk2",
          counter: 0,
          transports: null,
          device_name: null,
          created_at: "2026-12-05T10:00:00Z",
          last_used_at: null,
        },
        {
          id: ID_DA_OUTRA,
          user_id: "user-2",
          credential_id: "cred-outra",
          public_key: "pk3",
          counter: 0,
          transports: null,
          device_name: "Celular da outra",
          created_at: "2026-12-03T10:00:00Z",
          last_used_at: null,
        },
      ],
      passkey_challenges: [],
    },
    {
      gravar: true,
      padroes: { passkey_challenges: { expires_at: daqui(5) } },
      ...extra,
      rpc: {
        // o contrato da função do banco; a regra em si é provada em tests/sql/segundo-fator-no-login.sql
        brizu_remover_chave: (a) => {
          const { _user_id, _chave } = a as { _user_id: string; _chave: string };
          const todas = linhas("user_passkeys");
          const i = todas.findIndex((p) => p.id === _chave && p.user_id === _user_id);
          if (i < 0) return { data: "nao_encontrada", error: null };
          if (todas[i]!.unica) return { data: "ultimo_meio", error: null };
          todas.splice(i, 1);
          return { data: "removida", error: null };
        },
        // a regra é provada em tests/sql/chave-de-acesso-pede-fator.sql
        brizu_chave_pede_fator: () => ({ data: false, error: null }),
        brizu_cadastrar_chave: (a) => {
          const p = a as Record<string, unknown>;
          const todas = linhas("user_passkeys");
          if (todas.some((k) => k.credential_id === p._credencial)) {
            return { data: null, error: { code: "23505", message: "duplicate key" } };
          }
          todas.push({
            id: "nova",
            user_id: p._user_id,
            credential_id: p._credencial,
            public_key: p._chave_publica,
            counter: p._contador,
            transports: p._transportes,
            device_name: p._nome,
          });
          return { data: "cadastrada", error: null };
        },
        // a regra é provada em tests/sql/fator-so-de-quem-provou.sql
        brizu_recusa_do_segundo_fator: () => ({ data: null, error: null }),
        brizu_registrar_link_do_servidor: () => ({ data: true, error: null }),
        brizu_sessao_em_recuperacao: () => ({ data: null, error: null }),
        ...extra?.rpc,
      },
    },
  );
  (m.sb as unknown as { auth: unknown }).auth = {
    admin: {
      getUserById: async (id: string) => ({
        data: m.usuarios[id] ? { user: { id, ...m.usuarios[id] } } : { user: null },
        error: null,
      }),
      generateLink: async () => ({
        data: { user: { id: "user-1" }, properties: { hashed_token: "hash-1" } },
        error: null,
      }),
    },
  };
}
const linhas = (t: string) => m.sb!.tabelas[t]!;

beforeEach(() => {
  m.usuarios = {
    "user-1": { email: "dona@auth.exemplo.com.br", email_confirmed_at: "2026-11-01T00:00:00Z" },
    "user-2": { email: "outra@auth.exemplo.com.br", email_confirmed_at: "2026-11-01T00:00:00Z" },
  };
  m.envio = "enviado";
  m.enviados = [];
  m.conferidos = [];
  m.avisos = [];
  m.avisoPendura = false;
  m.codigoCerto = "123456";
  m.limite = {};
  m.chavesDeLimite = [];
  m.opcoesGeradas = [];
  m.opcoesDeLogin = [];
  m.assinaturaOk = true;
  m.semConfirmarPessoa = false;
  m.sessoes = [];
  m.sessaoAbre = true;
  m.opcoesDeConferencia = [];
  m.verificar = () => ({
    verified: true,
    registrationInfo: {
      credential: { id: "cred-novo", publicKey: new Uint8Array([1, 2, 3]), counter: 0 },
    },
  });
  montar();
});

describe("toda função das minhas passkeys exige login (anônimo não chega ao handler)", () => {
  it.each([
    ["listMyPasskeys", listMyPasskeys],
    ["deleteMyPasskey", deleteMyPasskey],
    ["beginPasskeyRegistration", beginPasskeyRegistration],
    ["finishPasskeyRegistration", finishPasskeyRegistration],
    ["pedirCodigoDaPasskey", pedirCodigoDaPasskey],
  ])("%s tem o requireSupabaseAuth", (_n, fn) => {
    expect((fn as unknown as { middlewares: unknown[] }).middlewares).toContain(exigeLogin);
  });
});

describe("listar", () => {
  it("mostra só as passkeys de quem chama, mais nova primeiro, sem chave nem credencial", async () => {
    const r = (await chamar(listMyPasskeys, undefined)) as Array<Record<string, unknown>>;
    expect(r).toEqual([
      {
        id: ID_DA_DONA_2,
        nome: null,
        transportes: [],
        criadaEm: "2026-12-05T10:00:00Z",
        ultimoUsoEm: null,
      },
      {
        id: ID_DA_DONA,
        nome: "iPhone",
        transportes: ["internal", "hybrid"],
        criadaEm: "2026-12-01T10:00:00Z",
        ultimoUsoEm: "2026-12-10T08:00:00Z",
      },
    ]);
  });

  it("a outra conta vê só a dela", async () => {
    const r = (await chamar(listMyPasskeys, undefined, ctx("user-2"))) as Array<{ id: string }>;
    expect(r.map((p) => p.id)).toEqual([ID_DA_OUTRA]);
  });

  it("erro do banco LANÇA com mensagem traduzida (a tela mostra erro, não 'vazio')", async () => {
    montar(undefined, { erros: { "user_passkeys.select": { message: "relation boom" } } });
    await expect(chamar(listMyPasskeys, undefined)).rejects.toThrow(
      "Não conseguimos carregar suas chaves de acesso. Tente de novo.",
    );
  });
});

describe("remover", () => {
  it("a dona remove a dela e recebe quantas restam", async () => {
    const r = await chamar(deleteMyPasskey, { id: ID_DA_DONA });
    expect(r).toEqual({ resultado: "removida", restantes: 1 });
    expect(linhas("user_passkeys").map((p) => p.id)).toEqual([ID_DA_DONA_2, ID_DA_OUTRA]);
  });

  it("id da passkey de OUTRA conta: nada muda, mesma resposta de id inexistente", async () => {
    const alheia = await chamar(deleteMyPasskey, { id: ID_DA_OUTRA });
    const inexistente = await chamar(deleteMyPasskey, { id: ID_INEXISTENTE });
    expect(alheia).toEqual({ resultado: "nao_encontrada" });
    expect(inexistente).toEqual(alheia);
    expect(linhas("user_passkeys")).toHaveLength(3);
  });

  it("a única porta da conta não sai: o banco recusa e a tela explica", async () => {
    linhas("user_passkeys")[0]!.unica = true;
    expect(await chamar(deleteMyPasskey, { id: ID_DA_DONA })).toEqual({ resultado: "ultimo_meio" });
    expect(linhas("user_passkeys")).toHaveLength(3);
  });

  it("remover a última de quem entra de outro jeito é permitido e devolve restantes 0", async () => {
    await chamar(deleteMyPasskey, { id: ID_DA_DONA });
    const r = await chamar(deleteMyPasskey, { id: ID_DA_DONA_2 });
    expect(r).toEqual({ resultado: "removida", restantes: 0 });
  });

  it("depois de removida, o login com ela falha (deixa de entrar)", async () => {
    await chamar(deleteMyPasskey, { id: ID_DA_DONA });
    const r = await (finishPasskeyAuthentication as unknown as Chamada)({
      data: {
        response: {
          id: "cred-dona-1",
          rawId: "cred-dona-1",
          type: "public-key",
          response: { clientDataJSON: "e30", authenticatorData: "x", signature: "y" },
        },
      },
    });
    expect(r).toEqual({ ok: false, error: CHAVE_DESCONHECIDA });
  });

  it("erro do banco não vaza a mensagem crua", async () => {
    montar(undefined, {
      rpc: {
        brizu_remover_chave: () => ({
          data: null,
          error: { message: "permission denied for table x" },
        }),
      },
    });
    const r = await chamar(deleteMyPasskey, { id: ID_DA_DONA });
    expect(r).toEqual({
      resultado: "erro",
      mensagem: "Não conseguimos remover agora. Tente de novo.",
    });
  });

  it("limite por conta: negado não apaga nada; o balde é da conta", async () => {
    m.limite = { "passkey:remocao:": false };
    const r = await chamar(deleteMyPasskey, { id: ID_DA_DONA });
    expect(r).toEqual({ resultado: "erro", mensagem: "Muitas tentativas. Aguarde um pouco." });
    expect(linhas("user_passkeys")).toHaveLength(3);
    expect(m.chavesDeLimite).toEqual(["passkey:remocao:user-1"]);
  });

  it("limitador fora do ar fecha a porta", async () => {
    m.limite = { "passkey:remocao:": "falha" };
    const r = (await chamar(deleteMyPasskey, { id: ID_DA_DONA })) as { resultado: string };
    expect(r.resultado).toBe("erro");
    expect(linhas("user_passkeys")).toHaveLength(3);
  });

  it("login antigo: pede para entrar de novo e não apaga nada (token roubado não remove)", async () => {
    const r = await chamar(deleteMyPasskey, { id: ID_DA_DONA }, ctx("user-1", 16 * 60));
    expect(r).toEqual({ resultado: "reautenticar" });
    expect(linhas("user_passkeys")).toHaveLength(3);
  });

  it("id que não é uuid é recusado na entrada", async () => {
    await expect(chamar(deleteMyPasskey, { id: "1 or 1=1" })).rejects.toThrow();
  });
});

describe("conta com segundo fator: cada passo confere a sessão que chama", () => {
  const chamadasDe = (nome: string) =>
    m.sb!.chamadasRpc.filter((c) => c.nome === nome).map((c) => c.args);
  const pedeFator = { brizu_chave_pede_fator: () => ({ data: true, error: null }) };

  it.each([
    ["pedir o código", pedirCodigoDaPasskey, undefined],
    ["começar", beginPasskeyRegistration, { codigo: "123456" }],
  ])(
    "%s sem o fator provado: pede a conferência, e o código do e-mail não é gasto",
    async (_n, fn, dados) => {
      montar(undefined, { rpc: pedeFator });
      expect(await chamar(fn, dados)).toEqual({ resultado: "confirmar" });
      expect(chamadasDe("brizu_chave_pede_fator")).toEqual([
        { _user_id: "user-1", _sessao: SESSAO },
      ]);
      expect(m.enviados).toEqual([]);
      expect(m.conferidos).toEqual([]);
      expect(linhas("passkey_challenges")).toHaveLength(0);
    },
  );

  it("sem resposta do banco, não segue", async () => {
    montar(undefined, {
      rpc: { brizu_chave_pede_fator: () => ({ data: null, error: { message: "banco fora" } }) },
    });
    expect(await chamar(pedirCodigoDaPasskey, undefined)).toMatchObject({ resultado: "erro" });
    expect(m.enviados).toEqual([]);
  });

  it("remover: o banco recebe a sessão, e a recusa dele chega à tela", async () => {
    montar(undefined, {
      rpc: { brizu_remover_chave: () => ({ data: "confirmar", error: null }) },
    });
    expect(await chamar(deleteMyPasskey, { id: ID_DA_DONA })).toEqual({ resultado: "confirmar" });
    expect(chamadasDe("brizu_remover_chave")).toEqual([
      { _user_id: "user-1", _chave: ID_DA_DONA, _sessao: SESSAO },
    ]);
    expect(linhas("user_passkeys")).toHaveLength(3);
  });
});

describe("cadastrar — pedir o código", () => {
  it("manda o código ao e-mail CONFIRMADO do Auth", async () => {
    const r = await chamar(pedirCodigoDaPasskey, undefined);
    expect(r).toEqual({ resultado: "enviado" });
    expect(m.enviados).toEqual(["dona@auth.exemplo.com.br"]);
    expect(m.chavesDeLimite).toEqual(["passkey:codigo:user-1"]);
  });

  it("sem envio de e-mail (SMTP fora): indisponível, nunca segue sem código", async () => {
    m.envio = "falha";
    const r = (await chamar(pedirCodigoDaPasskey, undefined)) as {
      resultado: string;
      mensagem: string;
    };
    expect(r.resultado).toBe("indisponivel");
    expect(r.mensagem).toMatch(/não dá para criar/);
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it("GoTrue recusa por excesso (429): avisa para aguardar, não diz 'indisponível'", async () => {
    m.envio = "limite";
    const r = await chamar(pedirCodigoDaPasskey, undefined);
    expect(r).toEqual({
      resultado: "erro",
      mensagem: "Você pediu muitos códigos. Aguarde alguns minutos e peça de novo.",
    });
  });

  it("login antigo: pede para entrar de novo e não manda e-mail", async () => {
    const r = await chamar(pedirCodigoDaPasskey, undefined, ctx("user-1", 16 * 60));
    expect(r).toEqual({ resultado: "reautenticar" });
    expect(m.enviados).toHaveLength(0);
  });

  it("e-mail não confirmado: recusa com o motivo e não manda", async () => {
    m.usuarios["user-1"]!.email_confirmed_at = null;
    const r = (await chamar(pedirCodigoDaPasskey, undefined)) as { resultado: string };
    expect(r.resultado).toBe("erro");
    expect(m.enviados).toHaveLength(0);
  });

  it("limite de pedidos por conta", async () => {
    m.limite = { "passkey:codigo:": false };
    const r = (await chamar(pedirCodigoDaPasskey, undefined)) as { resultado: string };
    expect(r.resultado).toBe("erro");
    expect(m.enviados).toHaveLength(0);
  });
});

describe("cadastrar — início", () => {
  it("login antigo (mais de 15 min): pede para entrar de novo e não cria desafio", async () => {
    const r = await chamar(beginPasskeyRegistration, { codigo: "123456" }, ctx("user-1", 16 * 60));
    expect(r).toEqual({ resultado: "reautenticar" });
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it("token sem amr (sem instante de login) também pede para entrar de novo", async () => {
    const r = await chamar(
      beginPasskeyRegistration,
      { codigo: "123456" },
      {
        userId: "user-1",
        claims: { email: "dona@exemplo.com.br" },
      },
    );
    expect(r).toEqual({ resultado: "reautenticar" });
  });

  it.each([
    ["sem e-mail", {}],
    ["com e-mail não confirmado", { email: "dona@auth.exemplo.com.br", email_confirmed_at: null }],
  ])("conta %s: recusa com o motivo (o código vai para o e-mail)", async (_n, conta) => {
    m.usuarios["user-1"] = conta;
    const r = await chamar(beginPasskeyRegistration, { codigo: "123456" });
    expect(r).toEqual({
      resultado: "erro",
      mensagem:
        "Para criar uma chave de acesso, sua conta precisa de um e-mail confirmado: é para ele que enviamos o código.",
    });
    expect(m.conferidos).toHaveLength(0);
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it("o token sozinho, sem o código, não cadastra (entrada recusada)", async () => {
    await expect(chamar(beginPasskeyRegistration, {})).rejects.toThrow();
    await expect(chamar(beginPasskeyRegistration, undefined)).rejects.toThrow();
    await expect(chamar(beginPasskeyRegistration, { codigo: "abc123" })).rejects.toThrow();
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it("código errado, vencido ou já usado (o GoTrue recusa): não abre o desafio", async () => {
    const r = await chamar(beginPasskeyRegistration, { codigo: "654321" });
    expect(r).toEqual({
      resultado: "codigo_invalido",
      mensagem: "Código errado ou vencido. Confira o e-mail ou peça um código novo.",
    });
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it("GoTrue recusa a conferência por excesso (429): 'muitas tentativas', não 'código errado'", async () => {
    const r = await chamar(beginPasskeyRegistration, { codigo: "429429" });
    expect(r).toEqual({
      resultado: "erro",
      mensagem: "Muitas tentativas. Aguarde alguns minutos e peça um código novo.",
    });
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it("GoTrue fora na conferência: 'tente de novo', não 'código errado'", async () => {
    const r = await chamar(beginPasskeyRegistration, { codigo: "500500" });
    expect(r).toEqual({
      resultado: "erro",
      mensagem: "Não conseguimos conferir o código agora. Tente de novo em instantes.",
    });
  });

  it("limite estourado não chega a consultar o Auth", async () => {
    m.limite = { "passkey:codigo:": false };
    let consultas = 0;
    const auth = (m.sb as unknown as { auth: { admin: { getUserById: unknown } } }).auth.admin;
    const original = auth.getUserById as (id: string) => Promise<unknown>;
    auth.getUserById = async (id: string) => {
      consultas += 1;
      return original(id);
    };
    await chamar(pedirCodigoDaPasskey, undefined);
    expect(consultas).toBe(0);
  });

  it("confere o código com o e-mail do Auth (não o do token) e a conta de quem chama", async () => {
    await chamar(beginPasskeyRegistration, { codigo: "123456" });
    expect(m.conferidos).toEqual([["dona@auth.exemplo.com.br", "123456", "user-1"]]);
  });

  it("limite de conferências por conta: barra antes de perguntar ao GoTrue", async () => {
    m.limite = { "passkey:conferir:": false };
    const r = (await chamar(beginPasskeyRegistration, { codigo: "123456" })) as {
      resultado: string;
    };
    expect(r.resultado).toBe("erro");
    expect(m.conferidos).toHaveLength(0);
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it("limite por conta no cadastro", async () => {
    m.limite = { "passkey:cadastro:": false };
    const r = (await chamar(beginPasskeyRegistration, { codigo: "123456" })) as {
      resultado: string;
    };
    expect(r.resultado).toBe("erro");
    expect(m.chavesDeLimite).toEqual(["passkey:cadastro:user-1"]);
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it(`teto de ${MAX_PASSKEYS_POR_CONTA} passkeys por conta`, async () => {
    montar(
      Array.from({ length: MAX_PASSKEYS_POR_CONTA }, (_, i) => ({
        id: `00000000-0000-4000-8000-00000000000${i}`,
        user_id: "user-1",
        credential_id: `c${i}`,
        transports: null,
      })),
    );
    const r = (await chamar(beginPasskeyRegistration, { codigo: "123456" })) as {
      resultado: string;
    };
    expect(r.resultado).toBe("erro");
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it("ok: guarda o desafio no servidor, da conta, e exclui as credenciais que ela já tem", async () => {
    const r = await chamar(beginPasskeyRegistration, { codigo: "123456" });
    expect(r).toMatchObject({ resultado: "ok", options: { challenge: "desafio-novo" } });
    expect(linhas("passkey_challenges")).toEqual([
      expect.objectContaining({ challenge: "desafio-novo", user_id: "user-1", kind: "register" }),
    ]);
    const o = m.opcoesGeradas[0] as { excludeCredentials: Array<{ id: string }> };
    expect(o.excludeCredentials.map((c) => c.id).sort()).toEqual(["cred-dona-1", "cred-dona-2"]);
    // o login não manda a lista de credenciais: a passkey tem de ser descobrível
    expect(o).toMatchObject({ authenticatorSelection: { residentKey: "required" } });
  });
});

describe("cadastrar — fim", () => {
  const clientData = (challenge: string) =>
    Buffer.from(JSON.stringify({ challenge, type: "webauthn.create" })).toString("base64url");
  const resposta = (challenge = "desafio-novo") => ({
    id: "cred-novo",
    rawId: "cred-novo",
    type: "public-key",
    response: {
      clientDataJSON: clientData(challenge),
      attestationObject: "att",
      transports: ["internal"],
    },
  });
  const desafio = (dono: string, expira = daqui(5), challenge = "desafio-novo") =>
    linhas("passkey_challenges").push({
      id: `ch-${dono}-${challenge}`,
      challenge,
      user_id: dono,
      kind: "register",
      expires_at: expira,
    });

  it("ok: consome o desafio e grava a passkey na conta de quem chama, com o nome limpo", async () => {
    desafio("user-1");
    const r = await chamar(finishPasskeyRegistration, {
      response: resposta(),
      deviceName: "  Meu‮iPhone\n novo  ",
    });
    expect(r).toEqual({ resultado: "ok" });
    expect(m.avisos).toEqual([["dona@auth.exemplo.com.br", "Meu iPhone novo"]]);
    expect(linhas("passkey_challenges")).toHaveLength(0);
    expect(linhas("user_passkeys").find((p) => p.credential_id === "cred-novo")).toMatchObject({
      user_id: "user-1",
      public_key: Buffer.from([1, 2, 3]).toString("base64url"),
      device_name: "Meu iPhone novo",
      transports: ["internal"],
    });
  });

  it("a conferência venceu no meio do cadastro: o banco recusa, e ninguém é avisado de chave nova", async () => {
    montar(undefined, {
      rpc: { brizu_cadastrar_chave: () => ({ data: "confirmar", error: null }) },
    });
    desafio("user-1");
    const r = await chamar(finishPasskeyRegistration, { response: resposta() });
    expect(r).toEqual({ resultado: "confirmar" });
    expect(m.sb!.chamadasRpc.at(-1)).toMatchObject({
      nome: "brizu_cadastrar_chave",
      args: { _user_id: "user-1", _sessao: SESSAO, _credencial: "cred-novo" },
    });
    expect(m.avisos).toEqual([]);
  });

  it("provedor de e-mail que nunca responde não segura a resposta do cadastro", async () => {
    desafio("user-1");
    m.avisoPendura = true;
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const inicio = Date.now();
      const r = await chamar(finishPasskeyRegistration, { response: resposta() });
      expect(r).toEqual({ resultado: "ok" });
      expect(Date.now() - inicio).toBeLessThan(PRAZO_DO_AVISO_MS + 1500);
      // o aviso pode se perder: fica no log
      expect(String(aviso.mock.calls[0]![0])).toContain("aviso de passkey nova passou do prazo");
    } finally {
      aviso.mockRestore();
    }
  }, 10_000);

  it("a mesma resposta reapresentada (replay) não encontra o desafio", async () => {
    desafio("user-1");
    await chamar(finishPasskeyRegistration, { response: resposta() });
    linhas("user_passkeys").splice(
      linhas("user_passkeys").findIndex((p) => p.credential_id === "cred-novo"),
      1,
    );
    const r = await chamar(finishPasskeyRegistration, { response: resposta() });
    expect(r).toEqual({
      resultado: "erro",
      mensagem: "O pedido de cadastro expirou. Tente de novo.",
    });
    expect(linhas("user_passkeys").some((p) => p.credential_id === "cred-novo")).toBe(false);
  });

  it("o desafio é consumido por UM DELETE ... RETURNING com todos os filtros, sem leitura antes", async () => {
    // a garantia de "só uma chamada concorrente leva a linha" é do Postgres
    // (DELETE ... RETURNING); aqui, que nenhuma leitura separada a precede
    desafio("user-1");
    await chamar(finishPasskeyRegistration, { response: resposta() });
    const doDesafio = m.sb!.chamadas.filter((c) => c.tabela === "passkey_challenges");
    expect(doDesafio.map((c) => c.operacao)).toEqual(["delete"]);
    const filtros = doDesafio[0]!.filtros.map(([op, col]) => `${col} ${op}`);
    expect(filtros).toEqual(
      expect.arrayContaining(["challenge eq", "kind eq", "user_id eq", "expires_at gt"]),
    );
  });

  it("falha do banco ao consumir o desafio fecha a porta", async () => {
    montar(undefined, {
      erros: { "passkey_challenges.delete": { message: "conexão caiu" } },
    });
    desafio("user-1");
    const r = (await chamar(finishPasskeyRegistration, { response: resposta() })) as {
      resultado: string;
    };
    expect(r.resultado).toBe("erro");
    expect(linhas("user_passkeys")).toHaveLength(3);
  });

  it("teto recusado pelo banco (gatilho, 23514): mensagem traduzida, nada gravado", async () => {
    montar(undefined, {
      rpc: {
        brizu_cadastrar_chave: () => ({
          data: null,
          error: { code: "23514", message: "brizu_passkeys_teto: a conta já tem 10 passkeys" },
        }),
      },
    });
    desafio("user-1");
    const r = await chamar(finishPasskeyRegistration, { response: resposta() });
    expect(r).toEqual({
      resultado: "erro",
      mensagem: `Você já tem ${MAX_PASSKEYS_POR_CONTA} chaves de acesso. Remova uma para criar outra.`,
    });
  });

  it("desafio de OUTRA conta não serve", async () => {
    desafio("user-2");
    const r = (await chamar(finishPasskeyRegistration, { response: resposta() })) as {
      resultado: string;
    };
    expect(r.resultado).toBe("erro");
    expect(linhas("user_passkeys")).toHaveLength(3);
    expect(linhas("passkey_challenges")).toHaveLength(1);
  });

  it("desafio vencido não serve", async () => {
    desafio("user-1", daqui(-1));
    const r = (await chamar(finishPasskeyRegistration, { response: resposta() })) as {
      resultado: string;
    };
    expect(r.resultado).toBe("erro");
    expect(linhas("user_passkeys")).toHaveLength(3);
  });

  it("login antigo no fim também barra (o token pode ter sido roubado entre os passos)", async () => {
    desafio("user-1");
    const r = await chamar(
      finishPasskeyRegistration,
      { response: resposta() },
      ctx("user-1", 20 * 60),
    );
    expect(r).toEqual({ resultado: "reautenticar" });
    expect(linhas("user_passkeys")).toHaveLength(3);
  });

  it("verificação que falha ou lança não grava nada (o desafio já foi gasto)", async () => {
    desafio("user-1");
    m.verificar = () => {
      throw new Error("origin mismatch");
    };
    const r = (await chamar(finishPasskeyRegistration, { response: resposta() })) as {
      resultado: string;
      mensagem: string;
    };
    expect(r).toEqual({
      resultado: "erro",
      mensagem:
        "Este aparelho não confirmou que é você. Use digital, rosto ou PIN e tente de novo.",
    });
    expect(linhas("user_passkeys")).toHaveLength(3);
    expect(linhas("passkey_challenges")).toHaveLength(0);
  });

  it("credencial repetida: mensagem traduzida", async () => {
    desafio("user-1");
    m.verificar = () => ({
      verified: true,
      registrationInfo: {
        credential: { id: "cred-outra", publicKey: new Uint8Array([9]), counter: 0 },
      },
    });
    const r = await chamar(finishPasskeyRegistration, { response: resposta() });
    expect(r).toEqual({ resultado: "erro", mensagem: "Esta chave de acesso já está cadastrada." });
  });
});

describe("nome do aparelho", () => {
  it.each([
    [undefined, null],
    ["   ", null],
    ["\u200b\u200b", null],
    ["Celular\tda\u0000Ana", "Celular da Ana"],
    ["x".repeat(80), "x".repeat(60)],
    ["a".repeat(59) + "\u{1F600}b", "a".repeat(59) + "\u{1F600}"],
  ])("%j -> %j", (entrada, saida) => {
    expect(limparNomeDoAparelho(entrada)).toBe(saida);
  });
});

describe("entrar com passkey: início não revela a conta", () => {
  // contas do Auth vistas pela função do banco (e-mail já em minúsculas)
  const CONTAS: Record<string, string> = { "dona@exemplo.com.br": "user-1" };
  const montarComBusca = (erro = false) =>
    montar(undefined, {
      rpc: {
        brizu_passkey_conta_por_email: (a) => {
          if (erro) return { data: null, error: { message: "banco fora" } };
          const email = String((a as { p_email: string }).p_email)
            .trim()
            .toLowerCase();
          return { data: CONTAS[email] ?? null, error: null };
        },
      },
    });
  const iniciar = async (email?: string) => {
    const antes = { tabelas: m.sb!.chamadas.length, rpc: m.sb!.chamadasRpc.length };
    const resposta = await chamar(beginPasskeyAuthentication, email ? { email } : {}, undefined);
    const trabalho = {
      tabelas: m.sb!.chamadas.slice(antes.tabelas).map((c) => `${c.tabela}.${c.operacao}`),
      rpc: m.sb!.chamadasRpc.slice(antes.rpc).map((c) => c.nome),
    };
    return { resposta, trabalho, desafio: linhas("passkey_challenges").at(-1)! };
  };
  const forma = (r: unknown) => Object.keys(r as object).sort();

  it("conta real com passkey: desafio sem lista de credenciais, preso à conta", async () => {
    montarComBusca();
    const { resposta, desafio } = await iniciar("Dona@Exemplo.com.br");
    expect(resposta).toEqual({ challenge: "desafio-login" });
    expect(m.opcoesDeLogin.at(-1)).toMatchObject({ allowCredentials: [] });
    expect(desafio.user_id).toBe("user-1");
  });

  it("e-mail sem conta e conta sem passkey: mesma forma e mesmo trabalho da conta real", async () => {
    montarComBusca();
    const real = await iniciar("dona@exemplo.com.br");
    const semConta = await iniciar("ninguem@exemplo.com.br");
    linhas("user_passkeys").splice(0, 2); // a dona fica sem passkey
    const semPasskey = await iniciar("dona@exemplo.com.br");
    for (const outra of [semConta, semPasskey]) {
      expect(forma(outra.resposta)).toEqual(forma(real.resposta));
      expect(outra.trabalho).toEqual(real.trabalho);
    }
    expect(real.trabalho).toEqual({
      tabelas: ["passkey_challenges.delete", "passkey_challenges.insert"],
      rpc: ["brizu_passkey_conta_por_email"],
    });
    expect(
      m.opcoesDeLogin.map((o) => (o as { allowCredentials: unknown[] }).allowCredentials),
    ).toEqual([[], [], []]);
    expect(semConta.desafio.user_id ?? null).toBeNull();
  });

  it("nunca varre o Auth (listUsers)", async () => {
    montarComBusca();
    const auth = (m.sb as unknown as { auth: { admin: Record<string, unknown> } }).auth.admin;
    auth.listUsers = () => {
      throw new Error("varreu o Auth");
    };
    await iniciar("ninguem@exemplo.com.br");
  });

  it("erro da busca: erro genérico (igual para qualquer e-mail), sem desafio, aviso no log", async () => {
    montarComBusca(true);
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const msg = "Não conseguimos iniciar o login agora. Tente de novo.";
      await expect(
        chamar(beginPasskeyAuthentication, { email: "dona@exemplo.com.br" }, undefined),
      ).rejects.toThrow(msg);
      await expect(
        chamar(beginPasskeyAuthentication, { email: "ninguem@exemplo.com.br" }, undefined),
      ).rejects.toThrow(msg);
      expect(linhas("passkey_challenges")).toHaveLength(0);
      expect(aviso).toHaveBeenCalledTimes(2);
      const texto = String(aviso.mock.calls[0]![0]);
      expect(texto).toContain("busca da conta por e-mail falhou");
      expect(texto).not.toContain("dona@");
    } finally {
      aviso.mockRestore();
    }
  });

  it("falha da limpeza: o login segue e fica no log", async () => {
    montar(undefined, {
      rpc: { brizu_passkey_conta_por_email: () => ({ data: "user-1", error: null }) },
      erros: { "passkey_challenges.delete": { message: "banco fora", code: "XX000" } },
    });
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = await chamar(
        beginPasskeyAuthentication,
        { email: "dona@exemplo.com.br" },
        undefined,
      );
      expect(r).toEqual({ challenge: "desafio-login" });
      expect(String(aviso.mock.calls[0]![0])).toContain("limpeza dos desafios vencidos falhou");
    } finally {
      aviso.mockRestore();
    }
  });

  it("desafio não gravado: erro genérico sem opções (com e sem conta), aviso no log", async () => {
    montar(undefined, {
      rpc: {
        brizu_passkey_conta_por_email: (a) => ({
          data: (a as { p_email: string }).p_email.startsWith("dona") ? "user-1" : null,
          error: null,
        }),
      },
      erros: { "passkey_challenges.insert": { message: "banco fora", code: "XX000" } },
    });
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const msg = "Não conseguimos iniciar o login agora. Tente de novo.";
      for (const email of ["dona@exemplo.com.br", "ninguem@exemplo.com.br"]) {
        await expect(chamar(beginPasskeyAuthentication, { email }, undefined)).rejects.toThrow(msg);
      }
      expect(aviso).toHaveBeenCalledTimes(2);
      const texto = String(aviso.mock.calls[0]![0]);
      expect(texto).toContain("desafio do login não gravado");
      expect(texto).not.toContain("dona@");
    } finally {
      aviso.mockRestore();
    }
  });

  it("do início ao fim: o desafio guarda o e-mail e só a conta dele fecha o login", async () => {
    montarComBusca();
    const fim = () =>
      chamar(
        finishPasskeyAuthentication,
        {
          response: {
            id: "cred-dona-1",
            rawId: "cred-dona-1",
            type: "public-key",
            response: {
              clientDataJSON: Buffer.from(JSON.stringify({ challenge: "desafio-login" })).toString(
                "base64url",
              ),
              authenticatorData: "x",
              signature: "y",
            },
          },
        },
        undefined,
      );
    const semConta = await iniciar("ninguem@exemplo.com.br");
    expect(semConta.desafio).toMatchObject({ email: "ninguem@exemplo.com.br" });
    expect(await fim()).toEqual({ ok: false, error: CHAVE_RECUSADA });
    const daDona = await iniciar("dona@exemplo.com.br");
    expect(daDona.desafio).toMatchObject({ email: "dona@exemplo.com.br", user_id: "user-1" });
    expect(await fim()).toMatchObject({ ok: true });
  });

  it("apaga os desafios vencidos e mantém os que ainda valem", async () => {
    montarComBusca();
    const vencido = new Date(Date.now() - 2 * 60_000).toISOString();
    // vencido há 30 s: dentro da folga contra relógio adiantado, fica
    const quaseVencido = new Date(Date.now() - 30_000).toISOString();
    linhas("passkey_challenges").push(
      {
        challenge: "folga",
        kind: "register",
        user_id: "user-2",
        email: null,
        expires_at: quaseVencido,
      },
      {
        challenge: "velho-1",
        kind: "authenticate",
        user_id: null,
        email: null,
        expires_at: vencido,
      },
      {
        challenge: "velho-2",
        kind: "register",
        user_id: "user-1",
        email: null,
        expires_at: vencido,
      },
      { challenge: "vale", kind: "authenticate", user_id: null, email: null, expires_at: daqui(3) },
    );
    await iniciar("ninguem@exemplo.com.br");
    expect(linhas("passkey_challenges").map((d) => d.challenge)).toEqual([
      "folga",
      "vale",
      "desafio-login",
    ]);
  });

  it("sem e-mail: não consulta a conta", async () => {
    montarComBusca();
    const { trabalho } = await iniciar();
    expect(trabalho).toEqual({
      tabelas: ["passkey_challenges.delete", "passkey_challenges.insert"],
      rpc: [],
    });
  });
});

describe("entrar com passkey: contador", () => {
  const entrarComADona = () => {
    linhas("passkey_challenges").push({
      challenge: "desafio-login",
      kind: "authenticate",
      user_id: "user-1",
      expires_at: daqui(5),
    });
    const clientDataJSON = Buffer.from(JSON.stringify({ challenge: "desafio-login" })).toString(
      "base64url",
    );
    return chamar(
      finishPasskeyAuthentication,
      {
        response: {
          id: "cred-dona-1",
          rawId: "cred-dona-1",
          type: "public-key",
          response: { clientDataJSON, authenticatorData: "x", signature: "y" },
        },
      },
      undefined,
    );
  };

  it("grava contador e último uso no login", async () => {
    montar();
    const r = (await entrarComADona()) as { ok: boolean };
    expect(r.ok).toBe(true);
    const dona = linhas("user_passkeys").find((p) => p.id === ID_DA_DONA)!;
    expect(dona.counter).toBe(1);
    expect(dona.last_used_at).not.toBe("2026-12-10T08:00:00Z");
  });

  it("a sessão nasce no servidor, da conta da chave, e o navegador recebe só os tokens", async () => {
    montar();
    expect(await entrarComADona()).toEqual({
      ok: true,
      email: "dona@auth.exemplo.com.br",
      access_token: "acesso",
      refresh_token: "renovacao",
    });
    expect(m.sessoes).toEqual([["hash-1", "user-1"]]);
  });

  it("aparelho que não confirma a pessoa é recusado, com a saída na frase, e nenhuma sessão abre", async () => {
    montar();
    m.semConfirmarPessoa = true;
    expect(await entrarComADona()).toEqual({ ok: false, error: CHAVE_RECUSADA });
    expect(m.opcoesDeConferencia).toEqual([
      expect.objectContaining({ requireUserVerification: true }),
    ]);
    expect(m.sessoes).toEqual([]);
  });

  it("sem o registro da sessão no banco, nada é entregue", async () => {
    montar();
    m.sessaoAbre = false;
    const r = (await entrarComADona()) as Record<string, unknown>;
    expect(r).toEqual({
      ok: false,
      error: "Não conseguimos iniciar o login agora. Tente de novo.",
    });
  });

  it("falha ao gravar o contador: o login segue e fica no log, sem dado pessoal", async () => {
    montar(undefined, { erros: { "user_passkeys.update": { message: "banco fora" } } });
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = (await entrarComADona()) as { ok: boolean };
      expect(r.ok).toBe(true);
      expect(aviso).toHaveBeenCalledTimes(1);
      const texto = String(aviso.mock.calls[0]![0]);
      expect(texto).toContain("contador não gravado");
      expect(texto).not.toContain("@");
    } finally {
      aviso.mockRestore();
    }
  });
});

describe("entrar com passkey: o login com e-mail só fecha na conta dele", () => {
  // desafio como o início grava: email digitado (ou null) e a conta achada (ou null)
  const fechar = (email: string | null, contaDoEmail: string | null, cred = "cred-dona-1") => {
    linhas("passkey_challenges").push({
      challenge: "desafio-login",
      kind: "authenticate",
      user_id: contaDoEmail,
      email,
      expires_at: daqui(5),
    });
    const clientDataJSON = Buffer.from(JSON.stringify({ challenge: "desafio-login" })).toString(
      "base64url",
    );
    return chamar(
      finishPasskeyAuthentication,
      {
        response: {
          id: cred,
          rawId: cred,
          type: "public-key",
          response: { clientDataJSON, authenticatorData: "x", signature: "y" },
        },
      },
      undefined,
    );
  };
  const RECUSA = { ok: false, error: CHAVE_RECUSADA };

  it("e-mail da dona com a passkey dela: entra", async () => {
    montar();
    expect(await fechar("dona@exemplo.com.br", "user-1")).toMatchObject({ ok: true });
  });

  it("sem e-mail (passkey descobrível): a credencial diz a conta e entra", async () => {
    montar();
    expect(await fechar(null, null)).toMatchObject({ ok: true });
  });

  it("e-mail sem conta (ou busca em erro) com assinatura válida: recusa, sem sessão", async () => {
    montar();
    expect(await fechar("ninguem@exemplo.com.br", null)).toEqual(RECUSA);
    expect(linhas("user_passkeys").find((p) => p.id === ID_DA_DONA)!.counter).toBe(0);
  });

  it("e-mail de outra conta: a mesma recusa do e-mail sem conta e da assinatura inválida", async () => {
    montar();
    const outraConta = await fechar("outra@exemplo.com.br", "user-2");
    const semConta = await fechar("ninguem@exemplo.com.br", null);
    m.assinaturaOk = false;
    const assinaturaRuim = await fechar("outra@exemplo.com.br", "user-2");
    expect(outraConta).toEqual(RECUSA);
    expect(semConta).toEqual(outraConta);
    expect(assinaturaRuim).toEqual(outraConta);
  });
});
