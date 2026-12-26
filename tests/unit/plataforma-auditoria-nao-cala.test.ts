import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * R64 V15: gravar a auditoria pode falhar. O supabase-js não lança erro, devolve: a falha era
 * descartada e ninguém sabia. Aqui a auditoria é a de verdade, com o banco recusando o registro.
 */
const LOJA = "11111111-1111-4111-8111-111111111111";
const ANTIGA = "22222222-2222-4222-8222-222222222222";
const ALVO = "33333333-3333-4333-8333-333333333333";

const estado = vi.hoisted(() => ({
  admin: null as unknown,
  sucesso: vi.fn(),
  aviso: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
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
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));
vi.mock("sonner", () => ({ toast: { success: estado.sucesso, warning: estado.aviso } }));

const ops = await import("@/lib/plataforma/platform-ops.functions");
const centers = await import("@/lib/plataforma/platform-centers.functions");
const users = await import("@/lib/plataforma/platform-users.functions");
const { avisarFeito } = await import("@/lib/plataforma/avisar-feito");

type Linha = Record<string, unknown>;
const chamar = (fn: unknown, data: Linha) =>
  (fn as (a: unknown) => Promise<Linha>)({
    data,
    context: { userId: "admin-1", supabase: {}, claims: {} },
  });

const RECUSA: OpcoesSupabaseMock = { erros: { "platform_audit_log.insert": { message: "caiu" } } };
let bloqueios: unknown[];
function banco(opcoes: OpcoesSupabaseMock = {}) {
  bloqueios = [];
  const sb = makeSupabaseMock(
    {
      shops: [{ id: LOJA, name: "Loja Prova", owner_id: ANTIGA, ai_paused_until: null }],
      platform_audit_log: [],
      shop_secrets: [],
      feature_flags: [],
      user_roles: [],
    },
    {
      gravar: true,
      rpc: { brizu_encerrar_sessoes: () => ({ data: true, error: null }) },
      ...opcoes,
    },
  );
  estado.admin = Object.assign(sb, {
    auth: {
      admin: {
        getUserById: async () => ({
          data: { user: { id: ALVO, email: "a@teste.invalid" } },
          error: null,
        }),
        generateLink: async () => ({
          data: { properties: { action_link: "https://exemplo.invalid/link" } },
          error: null,
        }),
        updateUserById: async (_id: string, mudanca: unknown) => {
          bloqueios.push(mudanca);
          return { error: null };
        },
      },
    },
  });
}
const ler = async (tabela: string) =>
  (await (estado.admin as SupabaseClient).from(tabela).select("*")).data as Linha[];

beforeEach(() => {
  banco();
  estado.sucesso.mockReset();
  estado.aviso.mockReset();
});

describe("o que não tem volta ou abre a conta de alguém exige o registro", () => {
  it.each([
    ["nova senha", users.platformResetPassword],
    ["entrar na conta", users.platformImpersonate],
  ])("ATAQUE: %s sem registro não entrega o link", async (_nome, fn) => {
    const dados = { user_id: ALVO, reason: "suporte" };
    await expect(chamar(fn, dados)).resolves.toMatchObject({
      action_link: "https://exemplo.invalid/link",
    });
    banco(RECUSA);
    await expect(chamar(fn, dados)).rejects.toThrow("NÃO foi entregue");
  });
});

describe("o que já foi feito não é desfeito, mas a falta do registro aparece", () => {
  const CASOS: Array<[string, unknown, Linha]> = [
    ["pausar a Sofia", ops.platformSofiaSetPause, { shop_id: LOJA, minutes: 60 }],
    ["instruções da Sofia", ops.platformSofiaUpdatePrompt, { shop_id: LOJA, prompt: "oi" }],
    ["restaurar opções", ops.platformRecoveryResetFlags, { shop_id: LOJA }],
    [
      "trocar o dono",
      centers.platformChangeShopOwner,
      { shop_id: LOJA, new_owner_id: ALVO, reason: "venda" },
    ],
    ["bloquear", users.platformBanUser, { user_id: ALVO }],
    ["reativar", users.platformUnbanUser, { user_id: ALVO }],
  ];

  it.each(CASOS)("%s", async (_nome, fn, dados) => {
    await expect(chamar(fn, dados)).resolves.toMatchObject({ ok: true, registrado: true });
    banco(RECUSA);
    await expect(chamar(fn, dados)).resolves.toMatchObject({ ok: true, registrado: false });
  });

  it("a pausa de emergência acontece mesmo com a auditoria fora do ar", async () => {
    banco(RECUSA);
    await chamar(ops.platformSofiaSetPause, { shop_id: LOJA, minutes: 60 });
    expect((await ler("shops"))[0].ai_paused_until).not.toBeNull();
  });

  it("a tela diz que foi feito e o que fazer com a falta do registro", () => {
    avisarFeito("Usuário bloqueado", true);
    expect(estado.sucesso).toHaveBeenCalledWith("Usuário bloqueado");
    avisarFeito("Usuário bloqueado", false);
    expect(estado.sucesso).toHaveBeenCalledTimes(1);
    expect(estado.aviso).toHaveBeenCalledWith(
      expect.stringMatching(/Usuário bloqueado.*NÃO ficou registrada.*Anote/),
      { duration: Infinity },
    );
  });
});
