import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// R48: o código do WhatsApp prova o telefone ANTES de a sessão existir, e nunca
// sai pela instância de uma loja.

const m = vi.hoisted(() => ({
  chamadas: [] as string[],
  rpc: { data: "confirmado" as string | null, error: null as { code: string } | null },
  consumidas: [{ id: "otp-1" }] as { id: string }[],
  reservadas: [{ id: "otp-1" }] as { id: string }[],
  instancia: "plataforma",
  createUser: vi.fn(),
  sendText: vi.fn(),
  gravados: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    validator: (v: (d: unknown) => unknown) => ({
      handler: (h: (a: { data: unknown }) => unknown) => (a: { data: unknown }) =>
        h({ data: v(a.data) }),
    }),
  }),
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("http://x") }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/conta/turnstile.server", () => ({ verificarTurnstile: async () => ({ ok: true }) }));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendText: m.sendText }));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (nome: string) =>
    ({
      OTP_HMAC_SECRET: "segredo-de-teste-com-32-caracteres",
      OTP_WA_INSTANCE: m.instancia,
      SUPABASE_URL: "http://auth",
      SUPABASE_PUBLISHABLE_KEY: "publica",
    })[nome],
}));

const hash = createHmac("sha256", "segredo-de-teste-com-32-caracteres")
  .update("5511977770001:123456")
  .digest("hex");

vi.mock("@/integrations/supabase/client.server", () => {
  const consulta = (tabela: string) => {
    let consumo = false;
    let reserva = false;
    const q: Record<string, unknown> = {};
    for (const nome of ["select", "eq", "is", "order", "limit", "gte", "lt", "or"])
      q[nome] = () => q;
    q["insert"] = () => {
      m.gravados.push(tabela);
      return q;
    };
    q["update"] = (v: Record<string, unknown>) => {
      consumo = "consumed_at" in v;
      reserva = "attempts" in v;
      return q;
    };
    q["maybeSingle"] = async () => ({
      data: {
        id: "otp-1",
        attempts: 0,
        code_hash: hash,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
      error: null,
    });
    q["then"] = (ok: (r: unknown) => unknown) =>
      Promise.resolve(
        // uma loja que gravou o nome da plataforma como seu não derruba o login (R64, A1)
        tabela === "shops"
          ? { data: [{ id: "loja-atacante" }], error: null }
          : { data: consumo ? m.consumidas : reserva ? m.reservadas : [], error: null, count: 0 },
      ).then(ok);
    return q;
  };
  return {
    supabaseAdmin: {
      from: consulta,
      rpc: async (nome: string, args: unknown) => {
        // o limite de taxa real roda por cima deste simulado
        if (nome === "rate_limit_check")
          return { data: [{ allowed: true, current_count: 1, retry_after: 0 }], error: null };
        m.chamadas.push(`rpc:${nome}:${JSON.stringify(args)}`);
        return m.rpc;
      },
      auth: {
        admin: {
          createUser: m.createUser,
          generateLink: async () => ({
            data: { user: { id: "u1" }, properties: { hashed_token: "t" } },
            error: null,
          }),
        },
      },
    },
  };
});
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      verifyOtp: async () => {
        m.chamadas.push("sessao");
        return { data: { session: { access_token: "a", refresh_token: "r" } }, error: null };
      },
    },
  }),
}));

const { sendWhatsAppOtp, verifyWhatsAppOtp } = await import("@/lib/conta/auth-otp.functions");
const verificar = () => verifyWhatsAppOtp({ data: { phone: "11977770001", code: "123456" } });
const PROVA = 'rpc:brizu_confirmar_telefone_whatsapp:{"_user_id":"u1","_fone":"5511977770001"}';

beforeEach(() => {
  m.chamadas.length = 0;
  m.rpc = { data: "confirmado", error: null };
  m.consumidas = [{ id: "otp-1" }];
  m.reservadas = [{ id: "otp-1" }];
  m.instancia = "plataforma";
  m.createUser.mockReset().mockResolvedValue({ data: {}, error: null });
  m.sendText.mockReset();
  m.gravados.length = 0;
});

describe("entrada por código do WhatsApp", () => {
  it("prova o telefone antes de criar a sessão, sem pôr o número na criação da conta", async () => {
    await expect(verificar()).resolves.toMatchObject({ ok: true, access_token: "a" });
    expect(m.chamadas).toEqual([PROVA, "sessao"]);
    expect(m.createUser.mock.calls[0]?.[0]).not.toHaveProperty("phone");
  });

  it.each([["numero_de_outra_conta"], ["numero_sem_prova"]])(
    "%s: entra mesmo sem a prova",
    async (resposta) => {
      m.rpc = { data: resposta, error: null };
      await expect(verificar()).resolves.toMatchObject({ ok: true });
    },
  );

  it.each([
    ["sem_desarme", null],
    [null, { code: "57014" }],
  ])("falha fechada (%s): sem sessão", async (data, error) => {
    m.rpc = { data, error };
    await expect(verificar()).resolves.toEqual({ ok: false, error: "falha ao criar sessão" });
    expect(m.chamadas).not.toContain("sessao");
  });

  it("código já consumido por outro pedido ao mesmo tempo: sem sessão", async () => {
    m.consumidas = [];
    await expect(verificar()).resolves.toEqual({ ok: false, error: "código inválido" });
    expect(m.chamadas).toEqual([]);
  });
});

describe("limite de tentativas", () => {
  it("quem não consegue reservar a tentativa não chega a comparar o código", async () => {
    m.reservadas = [];
    await expect(verificar()).resolves.toEqual({ ok: false, error: "código inválido" });
    expect(m.chamadas).toEqual([]);
  });
});

describe("envio do código", () => {
  const enviar = () => sendWhatsAppOtp({ data: { phone: "11977770001" } });

  it("sai pela instância da plataforma, mesmo com uma loja que gravou esse nome", async () => {
    await expect(enviar()).resolves.toEqual({ ok: true });
    expect(m.sendText).toHaveBeenCalledWith("plataforma", "5511977770001", expect.any(String));
  });

  it.each(["dz23_3a674076695b4c1c83509692", "dz23_3a674076695b4c1c83509692_r2"])(
    "instância com nome de loja (%s): o código não sai e nada é gravado",
    async (instancia) => {
      m.instancia = instancia;
      await expect(enviar()).resolves.toEqual({ ok: false, error: "serviço de OTP indisponível" });
      expect(m.sendText).not.toHaveBeenCalled();
      expect(m.gravados).toEqual([]);
      expect(m.chamadas).toEqual([]);
    },
  );
});
