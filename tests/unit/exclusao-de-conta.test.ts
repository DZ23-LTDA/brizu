/**
 * Exclusão da própria conta (Apple 5.1.1(v), Google Play, LGPD).
 * Login recente obrigatório. Cliente sem vínculos: apagada na hora pela função
 * do banco (sessões e refresh tokens saem em cascata), com o pedido registrado
 * ANTES e fechado pela própria função. Vínculo
 * (loja, equipe, profissional, assinatura, concessão, papel que não é de
 * cliente): pedido pendente, conta segue ativa (carência), nada é apagado.
 *
 * Mock único do Supabase em modo estrito (correção 11): as tabelas de vínculo,
 * os papéis e os pedidos são tabelas de verdade, com linhas de OUTRA conta ao
 * lado (só os vínculos da própria conta contam), e a função
 * excluir_conta_de_cliente é uma RPC registrada.
 *
 * Aqui só a DELEGAÇÃO (argumentos e leitura da resposta). O efeito da função
 * do banco (apaga a conta, fecha o pedido sem dado pessoal, audita, e um
 * impedimento não muda nada) é provado executando-a em
 * tests/sql/exclusao-de-conta-comportamento.sql (npm run test:db-local).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  /** o que a função do banco devolve; `pedidoNaHora` = o pedido já estava gravado ao chamá-la */
  respostaRpc: "excluida" as unknown,
  pedidoNaHora: null as null | boolean,
}));

// createServerFn de mentira: devolve o handler já com validação da entrada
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
        // assíncrono como a server function real: entrada inválida vira rejeição
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () =>
    new Request("https://brizu.com.br/x", { headers: { authorization: "Bearer jwt-1" } }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

import {
  excluirMinhaConta,
  LOGIN_RECENTE_SEGUNDOS,
  PRAZO_EXCLUSAO_DIAS,
  ultimoLogin,
  VINCULOS_QUE_ADIAM,
} from "@/lib/exclusao-de-conta.functions";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const agora = () => Math.floor(Date.now() / 1000);
const chamar = (data: unknown, loginHaSegundos = 60) =>
  (excluirMinhaConta as unknown as Chamada)({
    data,
    context: {
      userId: "user-1",
      claims: {
        email: "pessoa@exemplo.com.br",
        amr: [{ method: "password", timestamp: agora() - loginHaSegundos }],
      },
    },
  });

const PENDENTE = { resultado: "pendente", prazoDias: PRAZO_EXCLUSAO_DIAS, porque: "vinculo" };
const FALHA = { ...PENDENTE, porque: "falha" };

type Tabelas = Record<string, Record<string, unknown>[]>;
type Extra = Parameters<typeof makeSupabaseMock>[1];
/**
 * Toda tabela de vínculo tem uma linha de OUTRA conta (user-2); `ajuste`
 * acrescenta o que a conta user-1 tem.
 */
function montar(ajuste: (t: Tabelas) => void = () => {}, extra: Extra = {}) {
  const tabelas: Tabelas = {
    // pedido aberto de OUTRA conta, à frente: nunca pode ser reaproveitado
    account_deletion_requests: [
      { id: "pedido-de-outra", user_id: "user-2", status: "pendente", tipo: "pendente" },
    ],
    user_roles: [{ user_id: "user-2", role: "owner" }],
  };
  for (const [nome, coluna] of VINCULOS_QUE_ADIAM) tabelas[nome] = [{ [coluna]: "user-2" }];
  ajuste(tabelas);
  m.sb = makeSupabaseMock(tabelas, {
    gravar: true,
    // um pedido pendente por conta (índice único parcial no banco)
    unicas: { account_deletion_requests: ["user_id", "status"] },
    padroes: { account_deletion_requests: { id: "pedido-novo", status: "pendente" } },
    rpc: {
      excluir_conta_de_cliente: (args) => {
        const a = args as { _pedido_id: string };
        m.pedidoNaHora = m.sb!.tabelas.account_deletion_requests!.some(
          (p) => p.id === a._pedido_id,
        );
        return m.respostaRpc;
      },
    },
    ...extra,
  });
}
/** pedidos da PRÓPRIA conta (a tabela tem também o pedido aberto de outra) */
const pedidos = () =>
  m.sb!.tabelas.account_deletion_requests!.filter((p) => p.user_id === "user-1");
const pedidoDeOutra = () =>
  m.sb!.tabelas.account_deletion_requests!.find((p) => p.id === "pedido-de-outra");
const exclusoes = () => m.sb!.chamadasRpc.filter((c) => c.nome === "excluir_conta_de_cliente");
const nadaFeito = () => {
  expect(m.sb!.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  expect(m.sb!.chamadasRpc).toEqual([]);
};

describe("excluirMinhaConta", () => {
  beforeEach(() => {
    m.respostaRpc = "excluida";
    m.pedidoNaHora = null;
    montar();
  });

  it("exige digitar EXCLUIR (nada é gravado nem apagado sem isso)", async () => {
    await expect(chamar({ confirmacao: "excluir" })).rejects.toThrow();
    await expect(chamar({})).rejects.toThrow();
    expect(m.sb!.chamadas).toEqual([]);
    expect(m.sb!.chamadasRpc).toEqual([]);
  });

  it("login antigo pede para entrar de novo, sem gravar nem apagar", async () => {
    const r = await chamar({ confirmacao: "EXCLUIR" }, LOGIN_RECENTE_SEGUNDOS + 60);
    expect(r).toEqual({ resultado: "reautenticar" });
    expect(m.sb!.chamadas).toEqual([]);
    expect(m.sb!.chamadasRpc).toEqual([]);
  });

  it("token sem amr também pede login de novo", () => {
    expect(ultimoLogin({})).toBeNull();
    expect(ultimoLogin({ amr: [{ timestamp: 10 }, { timestamp: 30 }] })).toBe(30);
  });

  it("cliente (vínculos só de OUTRA conta): registra o pedido ANTES e a função do banco apaga", async () => {
    const r = await chamar({ confirmacao: "EXCLUIR", motivo: "não uso mais" });
    expect(r).toEqual({ resultado: "excluida" });
    expect(pedidos()).toEqual([
      {
        id: "pedido-novo",
        status: "pendente",
        user_id: "user-1",
        email: "pessoa@exemplo.com.br",
        tipo: "imediata",
        motivo: "não uso mais",
      },
    ]);
    expect(exclusoes()).toEqual([
      { nome: "excluir_conta_de_cliente", args: { _user_id: "user-1", _pedido_id: "pedido-novo" } },
    ]);
    // o pedido já estava gravado quando a função do banco foi chamada
    expect(m.pedidoNaHora).toBe(true);
    // o fechamento do pedido é feito pela própria função do banco
    expect(m.sb!.chamadas.filter((c) => c.operacao === "update")).toEqual([]);
  });

  it("vínculo criado no meio (a função do banco responde vinculo): pedido pendente", async () => {
    m.respostaRpc = "vinculo";
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual(PENDENTE);
    expect(pedidos()[0]).toMatchObject({ status: "pendente", tipo: "imediata" });
  });

  it.each(VINCULOS_QUE_ADIAM.map(([t, c]) => [t, c] as const))(
    "vínculo em %s: pedido pendente; nada apagado nem bloqueado (carência)",
    async (tabela, coluna) => {
      montar((t) => {
        t[tabela]!.push({ [coluna]: "user-1" });
      });
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual(PENDENTE);
      expect(m.sb!.chamadasRpc).toEqual([]);
      expect(pedidos()).toEqual([
        expect.objectContaining({
          user_id: "user-1",
          tipo: "pendente",
          email: "pessoa@exemplo.com.br",
        }),
      ]);
    },
  );

  it.each(["super_admin", "owner", "admin", "manager", "reception", "papel_novo"])(
    "papel %s (qualquer um que não seja de cliente) adia a exclusão",
    async (papel) => {
      montar((t) => {
        t.user_roles!.push({ user_id: "user-1", role: papel });
      });
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual(PENDENTE);
      expect(m.sb!.chamadasRpc).toEqual([]);
    },
  );

  it.each(["customer", "user"])(
    "papel de cliente (%s) não impede a exclusão imediata",
    async (papel) => {
      montar((t) => {
        t.user_roles!.push({ user_id: "user-1", role: papel });
      });
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual({ resultado: "excluida" });
    },
  );

  it("falha na função do banco: pedido segue aberto (pendente), nunca 'concluída'", async () => {
    m.respostaRpc = { data: null, error: { status: 500, message: "timeout" } };
    const r = await chamar({ confirmacao: "EXCLUIR" });
    // a tela diz que foi falha técnica (não inventa vínculo)
    expect(r).toEqual(FALHA);
    expect(pedidos()).toEqual([expect.objectContaining({ status: "pendente" })]);
    expect(m.sb!.chamadas.filter((c) => c.operacao === "update")).toEqual([]);
  });

  it("pedido repetido reaproveita o que já está aberto (sem duplicar)", async () => {
    montar((t) => {
      t.shops!.push({ owner_id: "user-1" });
      t.account_deletion_requests!.push({
        id: "pedido-aberto",
        user_id: "user-1",
        status: "pendente",
        tipo: "pendente",
      });
    });
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual(PENDENTE);
    expect(pedidos()).toEqual([expect.objectContaining({ id: "pedido-aberto" })]);
  });

  it("cliente com pedido já aberto: a exclusão usa o pedido aberto", async () => {
    montar((t) => {
      t.account_deletion_requests!.push({
        id: "pedido-aberto",
        user_id: "user-1",
        status: "pendente",
        tipo: "pendente",
      });
    });
    await expect(chamar({ confirmacao: "EXCLUIR" })).resolves.toEqual({ resultado: "excluida" });
    expect(exclusoes()[0]!.args).toEqual({ _user_id: "user-1", _pedido_id: "pedido-aberto" });
    expect(pedidos()).toHaveLength(1);
    expect(pedidoDeOutra()).toEqual({
      id: "pedido-de-outra",
      user_id: "user-2",
      status: "pendente",
      tipo: "pendente",
    });
  });

  it("erro ao conferir um vínculo não apaga nada e pede nova tentativa", async () => {
    montar(() => {}, { erros: { "shop_members.select": { message: "caiu" } } });
    await expect(chamar({ confirmacao: "EXCLUIR" })).rejects.toThrow(/Tente de novo/);
    nadaFeito();
  });

  it("erro ao conferir os papéis não apaga nada e pede nova tentativa", async () => {
    montar(() => {}, { erros: { "user_roles.select": { message: "caiu" } } });
    await expect(chamar({ confirmacao: "EXCLUIR" })).rejects.toThrow(/Tente de novo/);
    nadaFeito();
  });
});
