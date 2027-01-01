import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Item 1.165: o link de nova senha entra na conta. A plataforma pede, mas quem recebe é só a pessoa, por e-mail.
 * O Auth de mentira devolve segredos em todo lugar em que um dia pôde devolver; nenhum pode sair do servidor.
 */
const ALVO = "33333333-3333-4333-8333-333333333333";
const SEGREDO = "SEGREDO-DO-LINK";
const LINK = `https://auth.teste.invalid/verify?token=${SEGREDO}&type=recovery`;
const VAZADO = {
  properties: { action_link: LINK, hashed_token: SEGREDO, email_otp: SEGREDO },
  user: { recovery_token: SEGREDO },
};
type Conta = { email?: string; email_confirmed_at?: string | null };

const m = vi.hoisted(() => ({
  admin: null as unknown,
  reset: vi.fn(),
  gerar: vi.fn(),
  email: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = { middleware: () => b, validator: () => b, handler: (h: unknown) => h };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => undefined,
}));
vi.mock("@/lib/plataforma/origem-do-pedido.server", () => ({
  origemDoPedido: () => ({ ip: null, navegador: null }),
}));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: m.email }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.admin;
  },
}));

const { platformResetPassword } = await import("@/lib/plataforma/platform-users.functions");
const pedir = () =>
  (platformResetPassword as unknown as (a: unknown) => Promise<unknown>)({
    data: { user_id: ALVO, reason: "pediu pelo telefone" },
    context: { userId: "admin-1", claims: { email: "equipe@teste.invalid" } },
  });

function banco(conta: Conta | null, opcoes: OpcoesSupabaseMock = {}) {
  m.admin = Object.assign(
    makeSupabaseMock({ platform_audit_log: [] }, { gravar: true, ...opcoes }),
    {
      auth: {
        resetPasswordForEmail: m.reset,
        admin: {
          generateLink: m.gerar,
          getUserById: async () =>
            conta
              ? { data: { user: { id: ALVO, recovery_token: SEGREDO, ...conta } }, error: null }
              : { data: { user: null }, error: { message: `falhou em ${LINK}` } },
        },
      },
    },
  );
}
const auditoria = async () =>
  (await (m.admin as SupabaseClient).from("platform_audit_log").select("*")).data as Array<
    Record<string, unknown>
  >;

let saidas: unknown[][];
beforeEach(() => {
  saidas = [];
  for (const nivel of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, nivel).mockImplementation((...a) => void saidas.push(a));
  m.reset.mockReset().mockResolvedValue({ data: VAZADO, error: null });
  m.gerar.mockReset().mockResolvedValue({ data: VAZADO, error: null });
  m.email.mockReset().mockResolvedValue({ ok: true });
  banco({ email: "pessoa@teste.invalid", email_confirmed_at: "2026-01-01" });
});
afterEach(() => vi.restoreAllMocks());

/** tudo o que saiu do servidor: resposta, erro, log e auditoria */
async function tudoQueSaiu() {
  const voltou = await pedir().catch((e: unknown) =>
    e instanceof Error ? { ...e, nome: e.name, texto: e.message, causa: e.cause } : e,
  );
  return JSON.stringify([voltou, saidas, await auditoria(), m.email.mock.calls]);
}

describe("nova senha pedida pela plataforma", () => {
  it.each<[string, () => void]>([
    ["deu certo", () => {}],
    [
      "o Auth recusou",
      () => m.reset.mockResolvedValue({ data: VAZADO, error: { code: "x", message: LINK } }),
    ],
    ["o Auth não respondeu", () => m.reset.mockRejectedValue(new Error(LINK))],
    ["o aviso não saiu", () => m.email.mockRejectedValue(new Error(LINK))],
    ["a conta não foi lida", () => banco(null)],
    [
      "a auditoria recusou",
      () =>
        banco(
          { email: "pessoa@teste.invalid", email_confirmed_at: "2026-01-01" },
          { erros: { "platform_audit_log.insert": { message: "caiu" } } },
        ),
    ],
  ])(
    "ATAQUE (%s): link, token e código não saem na resposta, no erro, no log nem na auditoria",
    async (_c, preparar) => {
      preparar();
      expect(await tudoQueSaiu()).not.toMatch(
        /SEGREDO|action_link|hashed_token|email_otp|verify\?/,
      );
      expect(m.gerar).not.toHaveBeenCalled();
    },
  );

  it("a resposta só diz se deu certo e se a pessoa foi avisada", async () => {
    expect(await pedir()).toEqual({ ok: true, avisada: true });
    m.email.mockResolvedValue({ ok: false });
    expect(await pedir()).toEqual({ ok: true, avisada: false });
  });

  it("fica na auditoria com quem pediu e por quê, e a pessoa sabe que foi o suporte", async () => {
    await pedir();
    expect(await auditoria()).toEqual([
      expect.objectContaining({
        action: "user.password_reset",
        actor_id: "admin-1",
        actor_email: "equipe@teste.invalid",
        target_user_id: ALVO,
        reason: "pediu pelo telefone",
      }),
    ]);
    expect(m.email).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "pessoa@teste.invalid",
        subject: expect.stringContaining("equipe do Brizu"),
      }),
    );
  });

  it("o Auth recusou: não diz que enviou, não avisa a pessoa e registra a falha", async () => {
    m.reset.mockResolvedValue({ data: null, error: { code: "over_email_send_rate_limit" } });
    await expect(pedir()).rejects.toThrow("não saiu");
    expect(m.email).not.toHaveBeenCalled();
    expect((await auditoria()).map((l) => l.action)).toEqual([
      "user.password_reset",
      "user.password_reset_failed",
    ]);
  });

  it.each<[string, Conta, RegExp]>([
    [
      "e-mail não confirmado",
      { email: "p@teste.invalid", email_confirmed_at: null },
      /não foi confirmado.*Esqueci minha senha/,
    ],
    ["sem e-mail", {}, /não tem e-mail.*WhatsApp/],
    [
      "endereço interno do WhatsApp",
      { email: "wa_1@dz23.local", email_confirmed_at: "2026-01-01" },
      /não tem e-mail.*WhatsApp/,
    ],
  ])("%s: diz o que fazer e nada é enviado nem registrado como feito", async (_c, conta, texto) => {
    banco(conta);
    await expect(pedir()).rejects.toThrow(texto);
    expect(m.reset).not.toHaveBeenCalled();
    expect(m.email).not.toHaveBeenCalled();
    expect(await auditoria()).toEqual([]);
  });
});

describe("os irmãos: link que entra numa conta", () => {
  // quem gera, e por que o link não chega a outra pessoa. Uso novo entra aqui depois de lido
  const QUEM_GERA: Record<string, string> = {
    "src/lib/conta/entrada-whatsapp.server.ts":
      "a sessão volta a quem digitou o código do WhatsApp ou do e-mail",
    "src/lib/conta/passkeys.functions.ts": "volta ao aparelho que acabou de assinar com a passkey",
    "src/lib/plataforma/suporte-na-conta.server.ts":
      "o servidor consome; a sessão nasce marcada como suporte",
  };
  const comTexto = (texto: RegExp) =>
    readdirSync("src", { recursive: true, encoding: "utf8" })
      .map((f) => join("src", f).replaceAll("\\", "/"))
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith("/types.ts"))
      .filter((f) => texto.test(readFileSync(f, "utf8")))
      .sort();

  it("só a função única gera o link e lê o que ele traz: fora dela a sessão contaria como e-mail provado (3577)", () => {
    expect(comTexto(/\bgenerateLink\b|\baction_link\b|\bhashed_token\b|\bemail_otp\b/)).toEqual([
      "src/lib/conta/link-do-servidor.server.ts",
    ]);
  });
  it("e só estes a usam", () => {
    expect(comTexto(/await gerarLinkDoServidor\(/)).toEqual(Object.keys(QUEM_GERA).sort());
  });
});
