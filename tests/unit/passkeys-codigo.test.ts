/**
 * R111 — código no e-mail para cadastrar passkey (src/lib/conta/passkeys-codigo.server.ts)
 * e aviso de passkey nova (src/lib/conta/passkeys-aviso.server.ts).
 * O GoTrue é simulado no createClient: a conferência só vale para a conta de
 * quem chama, a sessão que ela cria é encerrada e o cliente é descartável.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  clientes: 0,
  opcoes: [] as unknown[],
  otp: { error: null as null | { status: number } },
  verificar: { data: {} as Record<string, unknown>, error: null as null | object },
  pedidosOtp: [] as unknown[],
  saidas: [] as Array<[string, string]>,
  avisos: [] as unknown[],
  registros: [] as unknown[],
  emails: [] as Array<Record<string, unknown>>,
  emailOk: true,
  saidaFalha: false,
  registro: true,
  codigo: { data: true, error: null } as { data: unknown; error: null | { code: string } },
  conferidos: 0,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, _chave: string, opcoes: unknown) => {
    m.clientes += 1;
    m.opcoes.push(opcoes);
    return {
      auth: {
        signInWithOtp: async (a: unknown) => {
          m.pedidosOtp.push(a);
          return { data: {}, error: m.otp.error };
        },
        verifyOtp: async () => {
          m.conferidos += 1;
          return m.verificar;
        },
      },
    };
  },
}));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (n: string) =>
    ({ SUPABASE_URL: "http://127.0.0.1:8100", SUPABASE_SERVICE_ROLE_KEY: "chave-de-teste" })[n],
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: unknown) => {
      if (nome === "brizu_registrar_codigo_do_servidor") {
        m.registros.push([args, m.conferidos]);
        return m.codigo;
      }
      m.avisos.push([nome, args]);
      return { data: m.registro, error: null };
    },
    auth: {
      admin: {
        signOut: async (jwt: string, escopo: string) => {
          m.saidas.push([jwt, escopo]);
          return { error: m.saidaFalha ? { status: 500 } : null };
        },
      },
    },
  },
}));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: async (e: Record<string, unknown>) => {
    m.emails.push(e);
    return m.emailOk ? { ok: true } : { ok: false, error: "RESEND_API_KEY não configurado" };
  },
}));

import {
  abrirSessaoDaChave,
  conferirCodigoDaPasskey,
  enviarCodigoDaPasskey,
} from "@/lib/conta/passkeys-codigo.server";
import { avisarPasskeyNova, montarAvisoDePasskeyNova } from "@/lib/conta/passkeys-aviso.server";

beforeEach(() => {
  m.clientes = 0;
  m.opcoes = [];
  m.otp = { error: null };
  m.pedidosOtp = [];
  m.saidas = [];
  m.avisos = [];
  m.registros = [];
  m.codigo = { data: true, error: null };
  m.conferidos = 0;
  m.emails = [];
  m.emailOk = true;
  m.saidaFalha = false;
  m.registro = true;
  m.verificar = {
    data: { user: { id: "user-1" }, session: { access_token: "jwt-da-conferencia" } },
    error: null,
  };
});

describe("enviar o código", () => {
  it("pede ao GoTrue sem criar conta, num cliente sem sessão guardada", async () => {
    expect(await enviarCodigoDaPasskey("dona@exemplo.com.br")).toBe("enviado");
    expect(m.pedidosOtp).toEqual([
      { email: "dona@exemplo.com.br", options: { shouldCreateUser: false } },
    ]);
    expect(m.opcoes[0]).toMatchObject({
      auth: { persistSession: false, autoRefreshToken: false },
    });
  });

  it("GoTrue sem SMTP (erro): falha; excesso de pedidos (429): limite", async () => {
    m.otp.error = { status: 500 };
    expect(await enviarCodigoDaPasskey("dona@exemplo.com.br")).toBe("falha");
    m.otp.error = { status: 429 };
    expect(await enviarCodigoDaPasskey("dona@exemplo.com.br")).toBe("limite");
  });
});

describe("conferir o código", () => {
  it("código desta conta: vale, e a sessão criada pela conferência é encerrada", async () => {
    expect(await conferirCodigoDaPasskey("dona@exemplo.com.br", "123456", "user-1")).toBe("valido");
    expect(m.saidas).toEqual([["jwt-da-conferencia", "local"]]);
  });

  it("ATAQUE: sem registrar antes, a conferência tiraria a própria dona da conta (3577)", async () => {
    await conferirCodigoDaPasskey("dona@exemplo.com.br", "123456", "user-1");
    expect(m.registros).toEqual([[{ _user_id: "user-1", _codigo: "123456" }, 0]]);
    m.codigo = { data: null, error: { code: "57014" } };
    expect(await conferirCodigoDaPasskey("dona@exemplo.com.br", "123456", "user-1")).toBe("falha");
    m.codigo = { data: false, error: null };
    expect(await conferirCodigoDaPasskey("dona@exemplo.com.br", "000000", "user-1")).toBe(
      "invalido",
    );
    expect(m.conferidos).toBe(1);
  });

  it("a sessão da conferência não vira aviso de aparelho novo", async () => {
    const jwt = `x.${btoa(JSON.stringify({ session_id: "sessao-1" }))}.x`;
    m.verificar = { data: { user: { id: "user-1" }, session: { access_token: jwt } }, error: null };
    await conferirCodigoDaPasskey("dona@exemplo.com.br", "123456", "user-1");
    expect(m.avisos).toEqual([["brizu_sessao_da_conferencia", { _sessao: "sessao-1" }]]);
  });

  it("código que o GoTrue recusa (errado, vencido ou reusado): não vale", async () => {
    m.verificar = { data: { user: null, session: null }, error: { status: 403 } };
    expect(await conferirCodigoDaPasskey("dona@exemplo.com.br", "000000", "user-1")).toBe(
      "invalido",
    );
    m.verificar = { data: { user: null, session: null }, error: { status: 429 } };
    expect(await conferirCodigoDaPasskey("dona@exemplo.com.br", "000000", "user-1")).toBe("limite");
    m.verificar = { data: { user: null, session: null }, error: { status: 502 } };
    expect(await conferirCodigoDaPasskey("dona@exemplo.com.br", "000000", "user-1")).toBe("falha");
  });

  it("código válido de OUTRA conta: não vale (e a sessão também é encerrada)", async () => {
    m.verificar = {
      data: { user: { id: "user-2" }, session: { access_token: "jwt-de-outra" } },
      error: null,
    };
    expect(await conferirCodigoDaPasskey("outra@exemplo.com.br", "123456", "user-1")).toBe(
      "invalido",
    );
    expect(m.saidas).toEqual([["jwt-de-outra", "local"]]);
  });

  it("revogação recusada pelo Auth ({ error }, sem lançar): fica no log, e a conferência segue", async () => {
    m.saidaFalha = true;
    const { logger } = await import("@/lib/infra/logger");
    expect(await conferirCodigoDaPasskey("dona@exemplo.com.br", "123456", "user-1")).toBe("valido");
    expect(logger.warn).toHaveBeenCalledWith(
      "[passkeys] não revoguei a sessão criada pela conferência do código",
    );
  });

  it("cada chamada usa um cliente novo (nunca o admin, nunca sessão reaproveitada)", async () => {
    await conferirCodigoDaPasskey("dona@exemplo.com.br", "123456", "user-1");
    await conferirCodigoDaPasskey("dona@exemplo.com.br", "123456", "user-1");
    expect(m.clientes).toBe(2);
  });
});

describe("sessão de quem provou a chave", () => {
  const jwt = `x.${btoa(JSON.stringify({ session_id: "sessao-1" }))}.x`;
  beforeEach(() => {
    m.verificar = {
      data: { user: { id: "user-1" }, session: { access_token: jwt, refresh_token: "r" } },
      error: null,
    };
  });

  it("grava que a sessão passou pela chave antes de entregar os tokens", async () => {
    expect(await abrirSessaoDaChave("hash", "user-1")).toEqual({
      access_token: jwt,
      refresh_token: "r",
    });
    expect(m.avisos).toEqual([
      ["brizu_sessao_por_chave", { _user_id: "user-1", _sessao: "sessao-1" }],
    ]);
    expect(m.saidas).toEqual([]);
  });

  it("sem o registro: não entrega nada e encerra a sessão", async () => {
    m.registro = false;
    expect(await abrirSessaoDaChave("hash", "user-1")).toBeNull();
    expect(m.saidas).toEqual([[jwt, "local"]]);
  });

  it("sessão de outra conta não é entregue nem registrada", async () => {
    expect(await abrirSessaoDaChave("hash", "user-2")).toBeNull();
    expect(m.avisos).toEqual([]);
  });
});

describe("aviso de passkey nova", () => {
  it("assunto pedido, nome do aparelho escapado e o caminho para remover", () => {
    const a = montarAvisoDePasskeyNova('<img src=x onerror="x">', "https://brizu.com.br");
    expect(a.assunto).toBe("Uma nova chave de acesso foi adicionada à sua conta");
    expect(a.html).not.toContain("<img");
    expect(a.html).toContain("&lt;img");
    expect(a.html).toContain('href="https://brizu.com.br/login"');
    expect(a.texto).toContain("remova a chave");
  });

  it("envia para o e-mail da conta; falha no envio não lança", async () => {
    await avisarPasskeyNova("dona@exemplo.com.br", "iPhone");
    expect(m.emails[0]).toMatchObject({
      to: "dona@exemplo.com.br",
      subject: "Uma nova chave de acesso foi adicionada à sua conta",
    });
    m.emailOk = false;
    await expect(avisarPasskeyNova("dona@exemplo.com.br", null)).resolves.toBeUndefined();
  });
});
