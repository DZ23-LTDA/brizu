import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/**
 * As duas funções da plataforma que trocam a dona da loja só respondem ok com a troca confirmada. A troca, a
 * equipe e a auditoria são uma transação do banco (20261124003515, provada em tests/sql/auditoria-da-equipe.sql
 * e tests/sql/troca-de-dona.sql): o servidor não grava nenhuma das três por fora.
 */
const LOJA = "11111111-1111-4111-8111-111111111111";
const ANTIGA = "22222222-2222-4222-8222-222222222222";
const NOVA = "33333333-3333-4333-8333-333333333333";

const estado = vi.hoisted(() => ({
  admin: null as unknown,
  auditoria: [] as unknown[],
  trocas: [] as Record<string, unknown>[],
  resposta: null as unknown,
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
vi.mock("@/lib/plataforma/platform-audit.server", () => ({
  logPlatformAudit: async (linha: unknown) => {
    estado.auditoria.push(linha);
  },
}));
vi.mock("@/lib/plataforma/origem-do-pedido.server", () => ({
  origemDoPedido: () => ({ ip: "10.0.0.1", navegador: "navegador" }),
}));
vi.mock("@/lib/financeiro/billing/encerrar-cobranca-anterior.server", () => ({
  encerrarCobrancasPendentes: async () => undefined,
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
    { shops: [{ id: LOJA, owner_id: dona }], profiles: [], ...tabelas },
    {
      gravar: true,
      ...opcoes,
      rpc: {
        brizu_conta_por_email: () => NOVA,
        brizu_plataforma_trocar_dona: (args) => {
          estado.trocas.push(args as Linha);
          return estado.resposta;
        },
        ...opcoes.rpc,
      },
    },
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
/** o servidor nunca grava a loja, a equipe, a função nem a auditoria por fora da rotina do banco */
const porFora = () => sb.chamadas.filter((c) => c.operacao !== "select" && c.tabela !== "profiles");

const chamar = (fn: unknown, data: Linha) =>
  (fn as (a: unknown) => Promise<Linha>)({
    data,
    context: { userId: "admin-1", supabase: {}, claims: { email: "admin@teste.invalid" } },
  });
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
  estado.trocas = [];
  estado.resposta = { data: "trocada", error: null };
  banco();
});

describe.each(CAMINHOS)("%s", (nome, trocar) => {
  it("pede a troca ao banco numa chamada só, com quem pediu, a dona que viu e a origem", async () => {
    await expect(trocar()).resolves.toMatchObject({ ok: true });
    const recuperar = nome === "platformRecoveryRecreateOwner";
    expect(estado.trocas).toEqual([
      {
        _ator: "admin-1",
        _ator_email: "admin@teste.invalid",
        _shop_id: LOJA,
        _nova_dona: NOVA,
        _dona_esperada: ANTIGA,
        _caminho: recuperar ? "recuperar" : "trocar",
        _motivo: recuperar ? undefined : "venda da loja",
        _ip: "10.0.0.1",
        _navegador: "navegador",
      },
    ]);
    // o e-mail da nova dona não vai para o registro
    expect(JSON.stringify(estado.trocas)).not.toContain("nova@teste.invalid");
    expect(porFora()).toEqual([]);
    expect(estado.auditoria).toEqual([]);
  });

  const TENTE = "Não foi possível trocar o dono. Nada mudou. Tente de novo.";
  const SEM_REGISTRO = "Não foi possível registrar a mudança na equipe. Nada mudou. Tente de novo.";
  it.each([
    ["auditoria fora do ar, pelo gatilho", { code: "P0001", message: SEM_REGISTRO }, SEM_REGISTRO],
    ["auditoria fora do ar, na rotina", { code: "23514", message: "violates check" }, TENTE],
    [
      "resposta que não chegou",
      { code: "", message: "TypeError: fetch failed" },
      "confira o dono antes de tentar de novo",
    ],
  ])("falha: %s — não diz que trocou, e só diz que nada mudou quando é certo", async (...caso) => {
    const [, error, frase] = caso;
    estado.resposta = { data: null, error };
    await expect(trocar()).rejects.toThrow(frase);
  });

  it.each([
    ["dona_mudou", "shop_owner_changed"],
    ["nao_existe", "shop_not_found"],
    [null, "shop_owner_changed"],
  ])("o banco respondeu %s: não trocou", async (data, erro) => {
    estado.resposta = { data, error: null };
    await expect(trocar()).rejects.toThrow(erro);
  });

  it("leitura da loja falhou: para antes de pedir a troca", async () => {
    banco({ erros: { "shops.select": { message: "caiu" } } });
    await expect(trocar()).rejects.toThrow("caiu");
    expect(estado.trocas).toEqual([]);
  });

  it("loja que não existe: recusa", async () => {
    await expect(trocar("44444444-4444-4444-8444-444444444444")).rejects.toThrow("shop_not_found");
    expect(estado.trocas).toEqual([]);
  });

  it("gravar a mesma dona (consertar a equipe) funciona", async () => {
    banco({}, NOVA);
    await expect(trocar()).resolves.toMatchObject({ ok: true });
    expect(estado.trocas).toEqual([
      expect.objectContaining({ _nova_dona: NOVA, _dona_esperada: NOVA }),
    ]);
  });
});

/** V5 da varredura de autorização: a conta que recebe a loja tem de ser de quem confirmou o e-mail. */
describe("recuperar a dona: conta que já existe com o e-mail", () => {
  const recuperar = CAMINHOS[1]![1];
  const nadaMudou = async () => {
    expect(estado.trocas).toEqual([]);
    expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(convites).toEqual([]);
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

  it("conta confirmada: vira a dona e o nome que ela já tinha fica como estava", async () => {
    banco({}, ANTIGA, { profiles: [{ id: NOVA, full_name: "Nome Escolhido Por Ela" }] });
    await expect(recuperar()).resolves.toEqual({ ok: true, owner_id: NOVA });
    expect(await ler("profiles")).toEqual([{ id: NOVA, full_name: "Nome Escolhido Por Ela" }]);
  });

  it("perfil não gravou: para antes da troca", async () => {
    banco({ erros: { "profiles.upsert": { message: "caiu" } } });
    await expect(recuperar()).rejects.toThrow("O estabelecimento continua com o mesmo dono.");
    expect(estado.trocas).toEqual([]);
  });

  it("e-mail sem conta: convida, e a conta convidada recebe a loja e o nome", async () => {
    banco({ rpc: { brizu_conta_por_email: () => null } });
    convite = { data: { user: { id: NOVA } }, error: null };
    await expect(recuperar()).resolves.toEqual({ ok: true, owner_id: NOVA });
    expect(convites).toEqual(["nova@teste.invalid"]);
    expect(estado.trocas).toEqual([expect.objectContaining({ _nova_dona: NOVA })]);
    expect(await ler("profiles")).toEqual([{ id: NOVA, full_name: "Nova Prova" }]);
  });

  it("e-mail sem conta e convite que não saiu: a tela fica sabendo e nada muda", async () => {
    banco({ rpc: { brizu_conta_por_email: () => null } });
    await expect(recuperar()).rejects.toThrow("Não foi possível enviar o convite.");
    expect(convites).toEqual(["nova@teste.invalid"]);
    expect(estado.trocas).toEqual([]);
  });
});
