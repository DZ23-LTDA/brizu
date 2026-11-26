/**
 * Exclusão da própria conta (Apple 5.1.1(v), Google Play, LGPD).
 * Login recente obrigatório. Cliente sem vínculos: apagada na hora pela função
 * do banco (sessões e refresh tokens saem em cascata), com o pedido registrado
 * ANTES e fechado pela própria função. Vínculo
 * (loja, equipe, profissional, assinatura, concessão, papel que não é de
 * cliente): pedido pendente, conta segue ativa (carência), nada é apagado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  vinculos: new Set<string>(),
  papeis: [] as string[],
  erroEm: null as string | null,
  erroExclusao: null as null | { status?: number; code?: string; message: string },
  erroSessoes: false,
  conflito: false,
  ordem: [] as string[],
  inserts: [] as Array<Record<string, unknown>>,
  updates: [] as Array<Record<string, unknown>>,
  sessoesRevogadas: [] as Array<{ jwt: string; escopo: string }>,
  deleteUser: vi.fn(),
  respostaRpc: "excluida" as string,
  updateUserById: vi.fn(),
}));

// createServerFn de mentira: devolve o handler já com validação da entrada
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => {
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

vi.mock("@/integrations/supabase/client.server", () => {
  const consulta = (tabela: string) => {
    let op = "select";
    const q: Record<string, unknown> = {};
    const fim = async () => {
      if (tabela === "user_roles") {
        if (m.erroEm === tabela) return { data: null, error: { message: "caiu" } };
        return { data: m.papeis.map((role) => ({ role })), error: null };
      }
      if (tabela !== "account_deletion_requests") {
        if (m.erroEm === tabela) return { data: null, error: { message: "caiu" } };
        return { data: m.vinculos.has(tabela) ? { x: 1 } : null, error: null };
      }
      if (op === "insert") {
        if (m.conflito) return { data: null, error: { code: "23505", message: "dup" } };
        return { data: { id: "pedido-1" }, error: null };
      }
      if (op === "update") return { data: null, error: null };
      return { data: { id: "pedido-aberto" }, error: null };
    };
    for (const nome of ["select", "eq", "limit", "order"]) q[nome] = () => q;
    q.maybeSingle = fim;
    q.insert = (linha: Record<string, unknown>) => {
      op = "insert";
      m.ordem.push("insert");
      m.inserts.push(linha);
      return q;
    };
    q.update = (linha: Record<string, unknown>) => {
      op = "update";
      m.ordem.push("update");
      m.updates.push(linha);
      return q;
    };
    q.then = (ok: (v: unknown) => unknown, falha: (e: unknown) => unknown) => fim().then(ok, falha);
    return q;
  };
  return {
    supabaseAdmin: {
      from: consulta,
      rpc: async (nome: string, args: Record<string, unknown>) => {
        m.ordem.push(nome);
        m.deleteUser(args._user_id);
        if (m.erroExclusao) return { data: null, error: m.erroExclusao };
        return { data: m.respostaRpc, error: null };
      },
      auth: {
        admin: {
          deleteUser: async (id: string) => {
            m.ordem.push("deleteUser");
            m.deleteUser(id);
            return { error: m.erroExclusao };
          },
          updateUserById: async (...a: unknown[]) => {
            m.updateUserById(...a);
            return { error: null };
          },
          signOut: async (jwt: string, escopo: string) => {
            m.ordem.push("signOut");
            if (m.erroSessoes) return { error: { message: "auth fora" } };
            m.sessoesRevogadas.push({ jwt, escopo });
            return { error: null };
          },
        },
      },
    },
  };
});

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

describe("excluirMinhaConta", () => {
  beforeEach(() => {
    m.vinculos.clear();
    Object.assign(m, {
      erroEm: null,
      erroExclusao: null,
      erroSessoes: false,
      conflito: false,
      respostaRpc: "excluida",
    });
    for (const lista of [m.papeis, m.ordem, m.inserts, m.updates, m.sessoesRevogadas]) {
      lista.length = 0;
    }
    m.deleteUser.mockReset();
    m.updateUserById.mockReset();
  });

  it("exige digitar EXCLUIR (nada é gravado nem apagado sem isso)", async () => {
    await expect(chamar({ confirmacao: "excluir" })).rejects.toThrow();
    await expect(chamar({})).rejects.toThrow();
    expect(m.ordem).toEqual([]);
  });

  it("login antigo pede para entrar de novo, sem gravar nem apagar", async () => {
    const r = await chamar({ confirmacao: "EXCLUIR" }, LOGIN_RECENTE_SEGUNDOS + 60);
    expect(r).toEqual({ resultado: "reautenticar" });
    expect(m.ordem).toEqual([]);
  });

  it("token sem amr também pede login de novo", () => {
    expect(ultimoLogin({})).toBeNull();
    expect(ultimoLogin({ amr: [{ timestamp: 10 }, { timestamp: 30 }] })).toBe(30);
  });

  it("cliente: registra o pedido e apaga NA MESMA TRANSAÇÃO que confere vínculos", async () => {
    const r = await chamar({ confirmacao: "EXCLUIR", motivo: "não uso mais" });
    expect(r).toEqual({ resultado: "excluida" });
    expect(m.ordem).toEqual(["insert", "excluir_conta_de_cliente"]);
    expect(m.deleteUser).toHaveBeenCalledWith("user-1");
    expect(m.inserts[0]).toMatchObject({ user_id: "user-1", tipo: "imediata" });
    // o fechamento do pedido é feito pela própria função do banco
    expect(m.updates).toHaveLength(0);
  });

  it("vínculo criado no meio (a função do banco responde vinculo): pedido pendente", async () => {
    m.respostaRpc = "vinculo";
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual(PENDENTE);
  });

  it.each(VINCULOS_QUE_ADIAM.map(([t]) => t))(
    "vínculo em %s: pedido pendente; nada apagado nem bloqueado (carência)",
    async (tabela) => {
      m.vinculos.add(tabela);
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual(PENDENTE);
      expect(m.deleteUser).not.toHaveBeenCalled();
      expect(m.updateUserById).not.toHaveBeenCalled();
      expect(m.inserts[0]).toMatchObject({ tipo: "pendente", email: "pessoa@exemplo.com.br" });
    },
  );

  it.each(["super_admin", "owner", "admin", "manager", "reception", "papel_novo"])(
    "papel %s (qualquer um que não seja de cliente) adia a exclusão",
    async (papel) => {
      m.papeis.push(papel);
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual(PENDENTE);
      expect(m.deleteUser).not.toHaveBeenCalled();
    },
  );

  it.each(["customer", "user"])(
    "papel de cliente (%s) não impede a exclusão imediata",
    async (papel) => {
      m.papeis.push(papel);
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual({ resultado: "excluida" });
    },
  );

  it("falha na função do banco: pedido segue aberto (pendente), nunca 'concluída'", async () => {
    m.erroExclusao = { status: 500, message: "timeout" };
    const r = await chamar({ confirmacao: "EXCLUIR" });
    // a tela diz que foi falha técnica (não inventa vínculo)
    expect(r).toEqual(FALHA);
    expect(m.updates).toHaveLength(0);
  });

  it("pedido repetido reaproveita o que já está aberto (sem duplicar)", async () => {
    m.vinculos.add("shops");
    m.conflito = true;
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual(PENDENTE);
  });

  it("erro ao conferir um vínculo não apaga nada e pede nova tentativa", async () => {
    m.erroEm = "shop_members";
    await expect(chamar({ confirmacao: "EXCLUIR" })).rejects.toThrow(/Tente de novo/);
    expect(m.deleteUser).not.toHaveBeenCalled();
    expect(m.inserts).toHaveLength(0);
  });
});
