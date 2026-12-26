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
let conta: unknown;
let convites: string[] = [];
let convite: unknown;
function banco(
  opcoes: OpcoesSupabaseMock = {},
  dona = ANTIGA,
  tabelas: Record<string, Linha[]> = {},
) {
  // sem shop_members: o servidor não grava a equipe por fora do gatilho (tabela não declarada é erro)
  sb = makeSupabaseMock(
    { shops: [{ id: LOJA, owner_id: dona }], profiles: [], user_roles: [], ...tabelas },
    { gravar: true, rpc: { brizu_conta_por_email: () => NOVA }, ...opcoes },
  );
  conta = { data: { user: { id: NOVA, email_confirmed_at: "2026-01-01T00:00:00Z" } }, error: null };
  convites = [];
  convite = { data: { user: null }, error: { message: "smtp down" } };
  estado.admin = Object.assign(sb, {
    auth: {
      admin: {
        getUserById: async (id: string) =>
          id === NOVA ? conta : { data: { user: null }, error: { message: "conta errada" } },
        inviteUserByEmail: async (email: string) => {
          convites.push(email);
          return convite;
        },
      },
    },
  });
}
const ler = async (tabela: string) =>
  (await (estado.admin as SupabaseClient).from(tabela).select("*")).data;
const lojas = () => ler("shops");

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

/** V5 da varredura de autorização: a conta que recebe a loja tem de ser de quem confirmou o e-mail. */
describe("recuperar a dona: conta que já existe com o e-mail", () => {
  const recuperar = CAMINHOS[1]![1];
  const nadaMudou = async () => {
    expect(await lojas()).toEqual([{ id: LOJA, owner_id: ANTIGA }]);
    expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(convites).toEqual([]);
    expect(estado.auditoria).toEqual([]);
  };

  it("ATAQUE: alguém cadastrou o e-mail da dona e nunca confirmou — não recebe a loja nem o papel", async () => {
    conta = { data: { user: { id: NOVA, email_confirmed_at: null } }, error: null };
    await expect(recuperar()).rejects.toThrow(/ainda não foi confirmado.*Nada mudou/);
    await nadaMudou();
  });

  it.each([
    ["erro do Auth", { data: { user: null }, error: { message: "caiu" } }],
    ["conta sumiu", { data: { user: null }, error: null }],
  ])("não conseguiu conferir a conta (%s): para antes de gravar", async (_caso, resposta) => {
    conta = resposta;
    await expect(recuperar()).rejects.toThrow("Não foi possível conferir a conta. Nada mudou.");
    await nadaMudou();
  });

  it("conta confirmada: vira a dona e o nome e os papéis que ela já tinha ficam como estavam", async () => {
    banco({}, ANTIGA, {
      profiles: [{ id: NOVA, full_name: "Nome Escolhido Por Ela" }],
      user_roles: [
        { user_id: NOVA, role: "customer" },
        { user_id: NOVA, role: "owner" },
      ],
    });
    await expect(recuperar()).resolves.toMatchObject({ ok: true });
    expect(await ler("profiles")).toEqual([{ id: NOVA, full_name: "Nome Escolhido Por Ela" }]);
    expect(await ler("user_roles")).toEqual([
      { user_id: NOVA, role: "customer" },
      { user_id: NOVA, role: "owner" },
    ]);
  });

  it("perfil não gravou: para antes da troca, sem papel nem registro", async () => {
    banco({ erros: { "profiles.upsert": { message: "caiu" } } });
    await expect(recuperar()).rejects.toThrow("O estabelecimento continua com o mesmo dono.");
    expect(await lojas()).toEqual([{ id: LOJA, owner_id: ANTIGA }]);
    expect(await ler("user_roles")).toEqual([]);
    expect(estado.auditoria).toEqual([]);
  });

  it("ATAQUE: a troca falhou — a conta não fica com o papel de dono", async () => {
    banco({ vazios: ["shops.update"] });
    await expect(recuperar()).rejects.toThrow("shop_owner_changed");
    expect(await ler("user_roles")).toEqual([]);
  });

  it("trocou, mas o papel não gravou: avisa o que falta fazer e registra a troca", async () => {
    banco({ erros: { "user_roles.upsert": { message: "caiu" } } });
    await expect(recuperar()).resolves.toMatchObject({
      ok: true,
      aviso: expect.stringMatching(/função Dono não foi gravada.*Usuários/),
    });
    expect(await lojas()).toEqual([{ id: LOJA, owner_id: NOVA }]);
    expect(estado.auditoria).toEqual([
      expect.objectContaining({ metadata: expect.objectContaining({ papel_gravado: false }) }),
    ]);
  });

  it("e-mail sem conta: convida, e a conta convidada recebe a loja, o nome e o papel", async () => {
    banco({ rpc: { brizu_conta_por_email: () => null } });
    convite = { data: { user: { id: NOVA } }, error: null };
    await expect(recuperar()).resolves.toMatchObject({ ok: true, owner_id: NOVA, aviso: null });
    expect(convites).toEqual(["nova@teste.invalid"]);
    expect(await lojas()).toEqual([{ id: LOJA, owner_id: NOVA }]);
    expect(await ler("profiles")).toEqual([{ id: NOVA, full_name: "Nova Prova" }]);
    expect(await ler("user_roles")).toEqual([{ user_id: NOVA, role: "owner" }]);
  });

  it("e-mail sem conta e convite que não saiu: a tela fica sabendo e nada muda", async () => {
    banco({ rpc: { brizu_conta_por_email: () => null } });
    await expect(recuperar()).rejects.toThrow("Não foi possível enviar o convite.");
    expect(convites).toEqual(["nova@teste.invalid"]);
    expect(await lojas()).toEqual([{ id: LOJA, owner_id: ANTIGA }]);
    expect(estado.auditoria).toEqual([]);
  });
});
