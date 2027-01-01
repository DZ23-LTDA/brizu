/**
 * Pedidos do titular às lojas (LGPD F2 e F3): as server fns de lgpd/pedidos.
 * Aqui só a DELEGAÇÃO: quem pede, cancela ou responde é sempre a conta do JWT
 * (context.userId); a entrada é validada; o erro do banco vira mensagem e o
 * log leva só o código. As regras (ficha do titular, gestão da loja, um aberto
 * por ficha, motivo, limite) são provadas executando as funções do banco em
 * tests/sql/lgpd-pedidos-titular.sql e tests/sql/lgpd-anonimizar-ficha.sql
 * (npm run test:db-local).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  respostas: {} as Record<string, unknown>,
  logs: [] as unknown[][],
  superAdmin: true,
  arquivos: 0,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: ((d: unknown) => unknown) | null = null;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar ? validar(a.data) : undefined, context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({
  logger: {
    error: (...a: unknown[]) => m.logs.push(a),
    warn: (...a: unknown[]) => m.logs.push(a),
    info: (...a: unknown[]) => m.logs.push(a),
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));
vi.mock("@/lib/lgpd/arquivos-lgpd.server", () => ({
  drenarFila: async () => {
    m.arquivos += 1;
    return { apagados: 0, pendentes: 0 };
  },
}));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!m.superAdmin) throw new Error("Forbidden: super_admin only");
  },
}));

import { FICHA_COM_CONTA, NUMERO_DE_OUTRA_FICHA } from "@/lib/lgpd/correcao";
import {
  anonimizarFichaLgpd,
  cancelarPedidoLgpd,
  FALHA_PEDIDO,
  lerPedido,
  listarPedidosLgpdDaLoja,
  listarPedidosLgpdPlataforma,
  meusPedidosLgpd,
  pedirExclusaoNaLoja,
  recusarPedidoLgpd,
  abrirCorrecaoLgpd,
  atenderCorrecaoLgpd,
  registrarPedidoNoBalcao,
  SEM_PERMISSAO,
} from "@/lib/lgpd/pedidos.functions";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (fn: unknown, data: unknown = undefined, userId = "user-1") =>
  (fn as Chamada)({
    data,
    context: {
      userId,
      claims: { session_id: "sessao-1" },
      supabase: {
        rpc: async (nome: string) => ({
          data: nome === "brizu_sessao_ve_desde" ? veDesde : [{ id: FICHA }],
          error: null,
        }),
      },
    },
  });
let veDesde = "-infinity";

const FICHA = "11111111-2222-4333-8444-555555555555";
const PEDIDO = "66666666-7777-4888-8999-000000000000";
const LOJA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

beforeEach(() => {
  veDesde = "-infinity";
  m.logs = [];
  m.superAdmin = true;
  m.arquivos = 0;
  m.respostas = {
    lgpd_meus_pedidos: [
      {
        ficha_id: FICHA,
        loja: "Loja",
        pedidos: [
          { id: PEDIDO, situacao: "aberto", pedido_em: "x", prazo_em: "y" },
          {
            id: "p0",
            situacao: "recusado",
            pedido_em: "w",
            prazo_em: "z",
            motivo_recusa: "Fiscal",
          },
        ],
      },
      { ficha_id: "f2", loja: "Outra", pedidos: [] },
      { ficha_id: "f3", loja: "Sem pedido", pedidos: [] },
      {
        ficha_id: null,
        loja: "Loja que saiu",
        sem_cadastro: true,
        pedidos: [{ id: "p9", situacao: "aberto", pedido_em: "a", prazo_em: "b" }],
      },
    ],
    lgpd_pedir_exclusao_na_loja: {
      situacao: "criado",
      id: PEDIDO,
      prazo_em: "2026-12-30T00:00:00Z",
    },
    lgpd_cancelar_pedido: "cancelado",
    lgpd_recusar_pedido: "recusado",
    lgpd_listar_pedidos_da_loja: {
      total: 7,
      pedidos: [{ id: PEDIDO, situacao: "aberto", origem: "titular", tipo: "exclusao_na_loja" }],
    },
    lgpd_registrar_conferencia: "registrada",
    lgpd_registrar_pedido_no_balcao: null,
    lgpd_abrir_correcao: null,
    lgpd_atender_correcao: null,
    lgpd_anonimizar_ficha: { situacao: "anonimizado", arquivos: 2 },
    lgpd_listar_pedidos_plataforma: {
      abertos: 600,
      atrasados: 3,
      vencidos: 2,
      pedidos: [
        {
          id: PEDIDO,
          situacao: "aberto",
          loja: "Loja",
          origem: "conta_excluida",
          tipo: "exclusao_na_loja",
        },
      ],
    },
  };
  m.sb = makeSupabaseMock(
    {},
    {
      rpc: Object.fromEntries(
        Object.keys(m.respostas).map((nome) => [nome, () => m.respostas[nome]]),
      ),
    },
  );
});

const erroDoBanco = (nome: string, code: string, message = "Titular Fulano ficha 123") => {
  m.sb = makeSupabaseMock(
    {},
    {
      rpc: { [nome]: () => ({ data: null, error: { code, message } }) },
    },
  );
};

describe("o titular e o ator vêm sempre do JWT", () => {
  it("pedir usa context.userId e a ficha validada; nada do corpo troca o titular", async () => {
    const r = await chamar(pedirExclusaoNaLoja, { fichaId: FICHA, _user_id: "user-2" });
    expect(r).toEqual({ resultado: "criado", id: PEDIDO, prazoEm: "2026-12-30T00:00:00Z" });
    expect(m.sb!.chamadasRpc).toEqual([
      {
        nome: "lgpd_pedir_exclusao_na_loja",
        args: { _user_id: "user-1", _client_id: FICHA, _sessao: "sessao-1" },
      },
    ]);
  });
  it("cancelar, recusar e listar da loja levam o usuário do JWT", async () => {
    await chamar(cancelarPedidoLgpd, { pedidoId: PEDIDO });
    await chamar(recusarPedidoLgpd, { pedidoId: PEDIDO, motivo: "  Obrigação fiscal da venda  " });
    await chamar(listarPedidosLgpdDaLoja, { shopId: LOJA });
    expect(m.sb!.chamadasRpc).toEqual([
      { nome: "lgpd_cancelar_pedido", args: { _user_id: "user-1", _pedido_id: PEDIDO } },
      {
        nome: "lgpd_recusar_pedido",
        args: { _ator_id: "user-1", _pedido_id: PEDIDO, _motivo: "Obrigação fiscal da venda" },
      },
      { nome: "lgpd_listar_pedidos_da_loja", args: { _ator_id: "user-1", _shop_id: LOJA } },
    ]);
  });
});

describe("entradas", () => {
  it.each([
    [pedirExclusaoNaLoja, { fichaId: "nao-uuid" }],
    [cancelarPedidoLgpd, {}],
    [recusarPedidoLgpd, { pedidoId: PEDIDO, motivo: "curto" }],
    [recusarPedidoLgpd, { pedidoId: PEDIDO, motivo: "x".repeat(501) }],
    [listarPedidosLgpdDaLoja, { shopId: "loja" }],
  ])("recusa entrada inválida sem chamar o banco", async (fn, data) => {
    await expect(chamar(fn, data)).rejects.toThrow();
    expect(m.sb!.chamadasRpc).toEqual([]);
  });
});

describe("respostas", () => {
  it("aparelho a confirmar: as duas recusas do banco chegam à tela", async () => {
    m.respostas.lgpd_pedir_exclusao_na_loja = { situacao: "confirme_o_aparelho" };
    expect(await chamar(pedirExclusaoNaLoja, { fichaId: FICHA })).toEqual({
      resultado: "confirme_o_aparelho",
    });
    m.respostas.lgpd_anonimizar_ficha = { situacao: "aparelho_sem_confirmacao" };
    expect(await chamar(anonimizarFichaLgpd, { pedidoId: PEDIDO, confirmacao: "ANONIMIZAR" })).toBe(
      "aparelho_sem_confirmacao",
    );
  });

  it("meus pedidos traz o histórico", async () => {
    const r = (await chamar(meusPedidosLgpd)) as {
      ficha_id: string | null;
      sem_cadastro: boolean;
      pedidos: { id: string }[];
    }[];
    expect(r).toHaveLength(4);
    expect(r[3]).toMatchObject({ ficha_id: null, sem_cadastro: true });
    expect(r[3]!.pedidos.map((p) => p.id)).toEqual(["p9"]);
    expect(r[0]!.sem_cadastro).toBe(false);
    expect(r[0]!.pedidos.map((p) => p.id)).toEqual([PEDIDO, "p0"]);
    expect(r[1]!.pedidos).toEqual([]);
    expect(r[2]!.pedidos).toEqual([]);
  });
  it("aparelho a confirmar: só a ficha que ele enxerga, sem pedido nem estabelecimento de antes", async () => {
    veDesde = "2026-12-27T10:00:00+00:00";
    const r = (await chamar(meusPedidosLgpd)) as { ficha_id: string; pedidos: unknown[] }[];
    expect(r.map((l) => l.ficha_id)).toEqual([FICHA]);
    expect(r[0]!.pedidos).toEqual([]);
  });
  it("lerPedido: limite, já aberto e formato inesperado", () => {
    expect(lerPedido({ situacao: "limite" })).toEqual({ resultado: "limite" });
    expect(lerPedido({ situacao: "ja_aberto", prazo_em: "b" })).toEqual({
      resultado: "ja_aberto",
      prazoEm: "b",
    });
    for (const v of [
      null,
      {},
      { situacao: "criado" },
      { situacao: "outra", id: "a", prazo_em: "b" },
    ]) {
      expect(() => lerPedido(v)).toThrow(FALHA_PEDIDO);
    }
  });
  it("situação inválida no cancelar ou recusar não passa", async () => {
    m.respostas.lgpd_cancelar_pedido = "apagado";
    await expect(chamar(cancelarPedidoLgpd, { pedidoId: PEDIDO })).rejects.toThrow(FALHA_PEDIDO);
    m.respostas.lgpd_recusar_pedido = "aberto";
    await expect(
      chamar(recusarPedidoLgpd, { pedidoId: PEDIDO, motivo: "Motivo com tamanho bom" }),
    ).rejects.toThrow(FALHA_PEDIDO);
  });
  it("recusar devolve 'ja_respondido' quando o pedido não estava aberto", async () => {
    m.respostas.lgpd_recusar_pedido = "ja_respondido";
    expect(
      await chamar(recusarPedidoLgpd, { pedidoId: PEDIDO, motivo: "Motivo com tamanho bom" }),
    ).toBe("ja_respondido");
  });
  it("plataforma exige super_admin antes de chamar o banco", async () => {
    m.superAdmin = false;
    await expect(chamar(listarPedidosLgpdPlataforma)).rejects.toThrow(/super_admin/);
    expect(m.sb!.chamadasRpc).toEqual([]);
    m.superAdmin = true;
    const r = (await chamar(listarPedidosLgpdPlataforma)) as {
      abertos: number;
      pedidos: unknown[];
    };
    expect(r.abertos).toBe(600);
    expect(r.pedidos).toHaveLength(1);
    expect(m.sb!.chamadasRpc[0]).toEqual({
      nome: "lgpd_listar_pedidos_plataforma",
      args: { _ator_id: "user-1" },
    });
  });
});

describe("resposta fora do formato é erro, não fila vazia", () => {
  it.each([null, [], {}, { total: 3 }, { pedidos: "x" }])("lista da loja: %j", async (v) => {
    m.respostas.lgpd_listar_pedidos_da_loja = v;
    await expect(chamar(listarPedidosLgpdDaLoja, { shopId: LOJA })).rejects.toThrow(FALHA_PEDIDO);
  });
  it.each([null, {}, { abertos: 1 }])("lista da plataforma: %j", async (v) => {
    m.respostas.lgpd_listar_pedidos_plataforma = v;
    await expect(chamar(listarPedidosLgpdPlataforma)).rejects.toThrow(FALHA_PEDIDO);
  });
  it("situação desconhecida em qualquer lista é erro, não some", async () => {
    const estranho = [{ id: "x", situacao: "em_analise" }];
    m.respostas.lgpd_listar_pedidos_da_loja = { total: 1, pedidos: estranho };
    await expect(chamar(listarPedidosLgpdDaLoja, { shopId: LOJA })).rejects.toThrow(FALHA_PEDIDO);
    m.respostas.lgpd_listar_pedidos_plataforma = { abertos: 1, pedidos: estranho };
    await expect(chamar(listarPedidosLgpdPlataforma)).rejects.toThrow(FALHA_PEDIDO);
    m.respostas.lgpd_meus_pedidos = [{ ficha_id: FICHA, loja: "Loja", pedidos: estranho }];
    await expect(chamar(meusPedidosLgpd)).rejects.toThrow(FALHA_PEDIDO);
    m.respostas.lgpd_meus_pedidos = [{ ficha_id: FICHA, loja: "Loja", pedidos: null }];
    await expect(chamar(meusPedidosLgpd)).rejects.toThrow(FALHA_PEDIDO);
  });
  it("item de meus pedidos fora do formato é erro, nunca cadastro apagado", async () => {
    for (const item of [
      null,
      { loja: "Loja", ficha_id: 7, pedidos: [] },
      { ficha_id: null, pedidos: [] },
    ]) {
      m.respostas.lgpd_meus_pedidos = [item];
      await expect(chamar(meusPedidosLgpd)).rejects.toThrow(FALHA_PEDIDO);
    }
  });
  it("meus pedidos sem lista é erro", async () => {
    m.respostas.lgpd_meus_pedidos = { x: 1 };
    await expect(chamar(meusPedidosLgpd)).rejects.toThrow(FALHA_PEDIDO);
  });
});

describe("totais das listas", () => {
  it("lista da loja traz o total", async () => {
    const r = (await chamar(listarPedidosLgpdDaLoja, { shopId: LOJA })) as {
      total: number;
      pedidos: unknown[];
    };
    expect(r).toEqual({
      total: 7,
      pedidos: [{ id: PEDIDO, situacao: "aberto", origem: "titular", tipo: "exclusao_na_loja" }],
    });
  });
  it("total ausente ou menor que a página vira o tamanho da página", async () => {
    m.respostas.lgpd_listar_pedidos_da_loja = {
      pedidos: [{ id: PEDIDO, situacao: "aberto", origem: "titular", tipo: "exclusao_na_loja" }],
    };
    const r = (await chamar(listarPedidosLgpdDaLoja, { shopId: LOJA })) as { total: number };
    expect(r.total).toBe(1);
  });
});

describe("erros do banco", () => {
  it("42501 vira 'sem permissão' e o log leva só o código", async () => {
    erroDoBanco("lgpd_pedir_exclusao_na_loja", "42501");
    await expect(chamar(pedirExclusaoNaLoja, { fichaId: FICHA })).rejects.toThrow(SEM_PERMISSAO);
    expect(JSON.stringify(m.logs)).toContain("42501");
    expect(JSON.stringify(m.logs)).not.toContain("Fulano");
  });
  it("22023 (motivo) vira a orientação do motivo", async () => {
    erroDoBanco("lgpd_recusar_pedido", "22023");
    await expect(
      chamar(recusarPedidoLgpd, { pedidoId: PEDIDO, motivo: "Motivo com tamanho bom" }),
    ).rejects.toThrow(/10 a 500/);
  });
  it("22023 fora da recusa não fala em motivo", async () => {
    erroDoBanco("lgpd_pedir_exclusao_na_loja", "22023");
    await expect(chamar(pedirExclusaoNaLoja, { fichaId: FICHA })).rejects.toThrow(FALHA_PEDIDO);
  });
  it("outro erro vira a falha genérica", async () => {
    erroDoBanco("lgpd_meus_pedidos", "57014");
    await expect(chamar(meusPedidosLgpd)).rejects.toThrow(FALHA_PEDIDO);
  });
});

describe("anonimizar (F3): a loja atende o pedido", () => {
  it("sem a palavra digitada, nada chega ao banco", async () => {
    for (const confirmacao of [undefined, "", "anonimizar", "SIM", " ANONIMIZAR X"]) {
      await expect(
        chamar(anonimizarFichaLgpd, { pedidoId: PEDIDO, confirmacao }),
      ).rejects.toThrow();
    }
    expect(m.sb!.chamadasRpc).toEqual([]);
    expect(m.arquivos).toBe(0);
  });
  it("quem anonimiza é a conta do JWT; depois os arquivos saem da fila", async () => {
    const r = await chamar(
      anonimizarFichaLgpd,
      { pedidoId: PEDIDO, confirmacao: "ANONIMIZAR", _ator_id: "outro" },
      "gerente-1",
    );
    expect(r).toBe("anonimizado");
    expect(m.sb!.chamadasRpc).toEqual([
      { nome: "lgpd_anonimizar_ficha", args: { _ator_id: "gerente-1", _pedido_id: PEDIDO } },
    ]);
    expect(m.arquivos).toBe(1);
  });
  it("pedido já respondido: devolve isso e ainda esvazia a fila (de uma vez anterior)", async () => {
    m.respostas.lgpd_anonimizar_ficha = { situacao: "ja_respondido" };
    expect(await chamar(anonimizarFichaLgpd, { pedidoId: PEDIDO, confirmacao: "ANONIMIZAR" })).toBe(
      "ja_respondido",
    );
    expect(m.arquivos).toBe(1);
  });
  it.each([null, "anonimizado", { situacao: "outra" }, {}])(
    "resposta fora do formato: %j",
    async (v) => {
      m.respostas.lgpd_anonimizar_ficha = v;
      await expect(
        chamar(anonimizarFichaLgpd, { pedidoId: PEDIDO, confirmacao: "ANONIMIZAR" }),
      ).rejects.toThrow(FALHA_PEDIDO);
      expect(m.arquivos).toBe(0);
    },
  );
  it("gerente de outra loja (42501): sem permissão e nenhum arquivo apagado", async () => {
    erroDoBanco("lgpd_anonimizar_ficha", "42501");
    await expect(
      chamar(anonimizarFichaLgpd, { pedidoId: PEDIDO, confirmacao: "ANONIMIZAR" }),
    ).rejects.toThrow(SEM_PERMISSAO);
    expect(m.arquivos).toBe(0);
    expect(JSON.stringify(m.logs)).not.toContain("Fulano");
  });
  it("pedido da página: a conferência é gravada antes; sem ela, nada é apagado", async () => {
    const dados = { pedidoId: PEDIDO, confirmacao: "ANONIMIZAR", conferencia: "documento" };
    const apagou = () =>
      m.sb!.chamadasRpc.filter((c: { nome: string }) => c.nome === "lgpd_anonimizar_ficha").length;
    m.respostas.lgpd_registrar_conferencia = "registrada";
    expect(await chamar(anonimizarFichaLgpd, dados, "gerente-1")).toBe("anonimizado");
    expect(m.sb!.chamadasRpc).toEqual([
      {
        nome: "lgpd_registrar_conferencia",
        args: { _ator_id: "gerente-1", _pedido_id: PEDIDO, _conferencia: "documento" },
      },
      { nome: "lgpd_anonimizar_ficha", args: { _ator_id: "gerente-1", _pedido_id: PEDIDO } },
    ]);
    m.respostas.lgpd_registrar_conferencia = "ja_respondido";
    expect(await chamar(anonimizarFichaLgpd, dados)).toBe("ja_respondido");
    m.respostas.lgpd_registrar_conferencia = null;
    await expect(chamar(anonimizarFichaLgpd, dados)).rejects.toThrow(FALHA_PEDIDO);
    expect(apagou()).toBe(1); // só a primeira, com a conferência gravada
    erroDoBanco("lgpd_registrar_conferencia", "42501");
    await expect(chamar(anonimizarFichaLgpd, dados)).rejects.toThrow(SEM_PERMISSAO);
    // falar pelo mesmo número não confere quem pediu pela página
    await expect(
      chamar(anonimizarFichaLgpd, { ...dados, conferencia: "pelo_telefone" }),
    ).rejects.toThrow();
    expect(apagou()).toBe(0);
  });
  it("balcão: quem registra é a conta do JWT, e a conferência é obrigatória", async () => {
    m.respostas.lgpd_registrar_pedido_no_balcao = {
      situacao: "criado",
      id: PEDIDO,
      prazo_em: "2027-01-11T00:00:00Z",
    };
    const pedido = { tipo: "exclusao_na_loja" };
    const dados = { fichaId: FICHA, conferencia: "pelo_telefone", pedido };
    expect(
      await chamar(registrarPedidoNoBalcao, { ...dados, _ator_id: "outro" }, "gerente-1"),
    ).toMatchObject({ resultado: "criado" });
    expect(m.sb!.chamadasRpc).toEqual([
      {
        nome: "lgpd_registrar_pedido_no_balcao",
        args: {
          _ator_id: "gerente-1",
          _client_id: FICHA,
          _conferencia: "pelo_telefone",
          _tipo: "exclusao_na_loja",
          _campos: undefined,
        },
      },
    ]);
    await expect(chamar(registrarPedidoNoBalcao, { fichaId: FICHA, pedido })).rejects.toThrow();
    erroDoBanco("lgpd_registrar_pedido_no_balcao", "42501");
    await expect(chamar(registrarPedidoNoBalcao, dados)).rejects.toThrow(SEM_PERMISSAO);
  });
  it("tipo desconhecido, ou correção sem dizer o quê, é erro: nunca vira pedido de apagar", async () => {
    const lista = (extra: object) => {
      m.respostas.lgpd_listar_pedidos_da_loja = {
        total: 1,
        pedidos: [{ id: PEDIDO, situacao: "aberto", origem: "balcao", ...extra }],
      };
      return chamar(listarPedidosLgpdDaLoja, { shopId: LOJA });
    };
    expect(await lista({ tipo: "correcao", campos: ["nome"] })).toMatchObject({ total: 1 });
    for (const errado of [
      {},
      { tipo: "copia" },
      { tipo: "correcao" },
      { tipo: "correcao", campos: [] },
      { tipo: "correcao", campos: ["cpf"] },
    ])
      await expect(lista(errado)).rejects.toThrow(FALHA_PEDIDO);
  });
  it("correção: quem corrige é a conta do JWT, e cada recusa do banco tem a sua frase", async () => {
    m.respostas.lgpd_atender_correcao = "atendido";
    const dados = { pedidoId: PEDIDO, valores: { nome: "Ana" }, conferencia: "documento" };
    expect(await chamar(atenderCorrecaoLgpd, { ...dados, _ator_id: "outro" }, "gerente-1")).toBe(
      "atendido",
    );
    expect(m.sb!.chamadasRpc).toEqual([
      {
        nome: "lgpd_atender_correcao",
        args: {
          _ator_id: "gerente-1",
          _pedido_id: PEDIDO,
          _valores: { nome: "Ana" },
          _conferencia: "documento",
        },
      },
    ]);
    // campo que não existe, e falar pelo número, nem chegam ao banco
    await expect(
      chamar(atenderCorrecaoLgpd, { ...dados, valores: { notes: "x" } }),
    ).rejects.toThrow();
    await expect(
      chamar(atenderCorrecaoLgpd, { ...dados, conferencia: "pelo_telefone" }),
    ).rejects.toThrow();
    for (const [codigo, mensagem, frase] of [
      ["22023", "ficha_com_conta", FICHA_COM_CONTA],
      ["23505", "telefone_ja_cadastrado", NUMERO_DE_OUTRA_FICHA],
      ["22023", "telefone_invalido", "Use um telefone do Brasil com DDD."],
      ["42501", "sem_permissao_na_loja", SEM_PERMISSAO],
      ["22023", "campo_nao_pedido", FALHA_PEDIDO],
    ] as const) {
      erroDoBanco("lgpd_atender_correcao", codigo, mensagem);
      await expect(chamar(atenderCorrecaoLgpd, dados)).rejects.toThrow(frase);
    }
  });
  it("abrir a correção: só marcou outro, já respondida, e formato inesperado", async () => {
    const abrir = (r: unknown) => {
      m.respostas.lgpd_abrir_correcao = r;
      return chamar(abrirCorrecaoLgpd, { pedidoId: PEDIDO });
    };
    expect(await abrir({ situacao: "aberto", tem_conta: false, valores: null })).toEqual({
      situacao: "aberto",
      tem_conta: false,
      valores: {},
    });
    expect(await abrir({ situacao: "ja_respondido" })).toEqual({ situacao: "ja_respondido" });
    await expect(abrir({ situacao: "aberto" })).rejects.toThrow(FALHA_PEDIDO);
    await expect(abrir(null)).rejects.toThrow(FALHA_PEDIDO);
  });
  it("origem desconhecida nas listas é erro, não some", async () => {
    m.respostas.lgpd_listar_pedidos_da_loja = {
      total: 1,
      pedidos: [{ id: PEDIDO, situacao: "aberto", origem: "outra", tipo: "exclusao_na_loja" }],
    };
    await expect(chamar(listarPedidosLgpdDaLoja, { shopId: LOJA })).rejects.toThrow(FALHA_PEDIDO);
    m.respostas.lgpd_listar_pedidos_plataforma = {
      abertos: 1,
      pedidos: [{ id: PEDIDO, situacao: "aberto", loja: "L", tipo: "exclusao_na_loja" }],
    };
    await expect(chamar(listarPedidosLgpdPlataforma)).rejects.toThrow(FALHA_PEDIDO);
  });
});
