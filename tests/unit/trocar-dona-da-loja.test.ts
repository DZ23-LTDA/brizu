import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/**
 * PLANO-BRIZU R63 (migração 20261124003158): as duas funções da plataforma que trocam a dona da loja só
 * respondem ok com a troca confirmada, e a equipe fica com o gatilho do banco (provado em
 * tests/sql/troca-de-dona.sql). Antes uma ignorava o erro da troca e a outra o erro da equipe.
 */
const LOJA = "11111111-1111-4111-8111-111111111111";
const ANTIGA = "22222222-2222-4222-8222-222222222222";
const NOVA = "33333333-3333-4333-8333-333333333333";

const estado = vi.hoisted(() => ({ admin: null as unknown, auditoria: [] as unknown[] }));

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
vi.mock("@/lib/plataforma/platform-audit.server", () => ({
  logPlatformAudit: async (linha: unknown) => {
    estado.auditoria.push(linha);
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));

const { platformChangeShopOwner } = await import("@/lib/plataforma/platform-centers.functions");
const { platformRecoveryRecreateOwner } = await import("@/lib/plataforma/platform-ops.functions");

type Linha = Record<string, unknown>;
let sb: ReturnType<typeof makeSupabaseMock>;
function banco(opcoes: OpcoesSupabaseMock = {}, dona = ANTIGA) {
  // sem shop_members: o servidor não grava a equipe por fora do gatilho (tabela não declarada é erro)
  sb = makeSupabaseMock(
    { shops: [{ id: LOJA, owner_id: dona }], profiles: [], user_roles: [] },
    { gravar: true, rpc: { brizu_conta_por_email: () => NOVA }, ...opcoes },
  );
  estado.admin = sb;
}
const lojas = async () => (await (estado.admin as SupabaseClient).from("shops").select("*")).data;

const chamar = (fn: unknown, data: Linha) =>
  (fn as (a: unknown) => Promise<Linha>)({ data, context: { userId: "admin-1", supabase: {} } });
const CAMINHOS: Array<[string, (loja?: string) => Promise<Linha>]> = [
  [
    "platformChangeShopOwner",
    (loja = LOJA) =>
      chamar(platformChangeShopOwner, {
        shop_id: loja,
        new_owner_id: NOVA,
        reason: "venda da loja",
      }),
  ],
  [
    "platformRecoveryRecreateOwner",
    (loja = LOJA) =>
      chamar(platformRecoveryRecreateOwner, {
        shop_id: loja,
        email: "nova@teste.invalid",
        name: "Nova Prova",
      }),
  ],
];

beforeEach(() => {
  estado.auditoria = [];
  banco();
});

describe.each(CAMINHOS)("%s", (_nome, trocar) => {
  it("troca a dona numa gravação só e registra quem era a dona", async () => {
    await expect(trocar()).resolves.toMatchObject({ ok: true });
    expect(await lojas()).toEqual([{ id: LOJA, owner_id: NOVA }]);
    expect(sb.chamadas.filter((c) => c.tabela === "shop_members")).toEqual([]);
    expect(estado.auditoria).toEqual([
      expect.objectContaining({
        target_shop_id: LOJA,
        target_user_id: NOVA,
        metadata: expect.objectContaining({ from: ANTIGA }),
      }),
    ]);
  });

  it.each([
    ["leitura da loja", { erros: { "shops.select": { message: "caiu" } } }, "caiu"],
    ["troca", { erros: { "shops.update": { message: "caiu" } } }, "caiu"],
    ["troca sem confirmação do banco", { vazios: ["shops.update"] }, "shop_owner_changed"],
  ] as Array<[string, OpcoesSupabaseMock, string]>)(
    "falha em: %s — não diz que trocou nem registra a troca",
    async (_onde, opcoes, erro) => {
      banco(opcoes);
      await expect(trocar()).rejects.toThrow(erro);
      expect(estado.auditoria).toEqual([]);
    },
  );

  it("loja que não existe: recusa", async () => {
    await expect(trocar("44444444-4444-4444-8444-444444444444")).rejects.toThrow("shop_not_found");
    expect(estado.auditoria).toEqual([]);
  });

  it("outra troca passou na frente: não grava por cima", async () => {
    await expect(trocar()).resolves.toMatchObject({ ok: true });
    const gravou = sb.chamadas.find((c) => c.tabela === "shops" && c.operacao === "update");
    expect(gravou?.filtros).toContainEqual(["eq", "owner_id", ANTIGA]);
  });

  it("gravar a mesma dona (consertar a equipe) funciona", async () => {
    banco({}, NOVA);
    await expect(trocar()).resolves.toMatchObject({ ok: true });
    expect(sb.chamadas.some((c) => c.tabela === "shops" && c.operacao === "update")).toBe(true);
  });
});
