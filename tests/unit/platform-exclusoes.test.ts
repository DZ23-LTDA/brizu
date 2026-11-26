/**
 * Plataforma (super_admin): concluir e cancelar pedidos de exclusão. Cada ação
 * é uma escrita condicional; sem transição, não há auditoria. O pedido não
 * bloqueia a conta, então nenhuma ação mexe em ban.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ID = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";

const m = vi.hoisted(() => ({
  superAdmin: true,
  status: "pendente" as string,
  contaApagada: false,
  erroAuthLeitura: false,
  transicaoAfeta: true,
  updates: [] as Array<Record<string, unknown>>,
  auditorias: [] as Array<Record<string, unknown>>,
  updateUserById: vi.fn(),
  respostaRpc: "concluida" as string,
  rpcs: [] as Array<{ nome: string; args: unknown }>,
}));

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
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!m.superAdmin) throw new Error("Forbidden: super_admin only");
  },
}));
vi.mock("@/lib/platform-audit.server", () => ({
  logPlatformAudit: async (ev: Record<string, unknown>) => {
    m.auditorias.push(ev);
  },
}));
vi.mock("@/integrations/supabase/client.server", () => {
  const consulta = () => {
    const q: Record<string, unknown> = {};
    let op = "select";
    let filtraPendente = false;
    for (const nome of ["select", "order", "limit"]) q[nome] = () => q;
    q.eq = (c: string, v: unknown) => {
      if (c === "status" && v === "pendente") filtraPendente = true;
      return q;
    };
    q.update = (l: Record<string, unknown>) => {
      op = "update";
      m.updates.push(l);
      return q;
    };
    q.maybeSingle = async () => {
      if (op === "update") {
        // transição condicional: só devolve linha se ainda estava pendente
        const afetou = filtraPendente && m.status === "pendente" && m.transicaoAfeta;
        return { data: afetou ? { id: "x", user_id: "user-1" } : null, error: null };
      }
      return {
        data: { id: "x", user_id: "user-1", status: m.status, email: "pessoa@exemplo.com.br" },
        error: null,
      };
    };
    q.then = (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: op === "update" ? null : [], error: null }).then(ok);
    return q;
  };
  return {
    supabaseAdmin: {
      from: consulta,
      rpc: async (nome: string, args: unknown) => {
        m.rpcs.push({ nome, args });
        return { data: m.respostaRpc, error: null };
      },
      auth: {
        admin: {
          getUserById: async () => {
            if (m.erroAuthLeitura) {
              return { data: { user: null }, error: { status: 500, message: "auth fora" } };
            }
            if (m.contaApagada) {
              return {
                data: { user: null },
                error: { status: 404, code: "user_not_found", message: "User not found" },
              };
            }
            return { data: { user: { id: "user-1" } }, error: null };
          },
          updateUserById: async (...a: unknown[]) => {
            m.updateUserById(...a);
            return { error: null };
          },
        },
      },
    },
  };
});

import {
  platformCancelarPedidoDeExclusao,
  platformConcluirPedidoDeExclusao,
} from "@/lib/platform-exclusoes.functions";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const ctx = { supabase: {}, userId: "admin-1", claims: { email: "admin@brizu.com.br" } };
const chamar = (fn: unknown, extra: Record<string, unknown> = {}) =>
  (fn as Chamada)({ data: { id: ID, ...extra }, context: ctx });
const concluir = (confirmacao = "pessoa@exemplo.com.br") =>
  chamar(platformConcluirPedidoDeExclusao, { confirmacao });
const cancelar = () => chamar(platformCancelarPedidoDeExclusao, { referencia: "e-mail de 26/11" });

describe("platform: pedidos de exclusão", () => {
  beforeEach(() => {
    Object.assign(m, {
      superAdmin: true,
      status: "pendente",
      contaApagada: false,
      erroAuthLeitura: false,
      transicaoAfeta: true,
      respostaRpc: "concluida",
    });
    m.rpcs.length = 0;
    m.updates.length = 0;
    m.auditorias.length = 0;
    m.updateUserById.mockReset();
  });

  it("só super_admin age", async () => {
    m.superAdmin = false;
    await expect(concluir()).rejects.toThrow(/super_admin/);
    await expect(cancelar()).rejects.toThrow(/super_admin/);
    expect(m.updates).toHaveLength(0);
  });

  it.each([
    ["loja", /dona de um estabelecimento/],
    ["assinatura", /assinatura Stripe/],
    ["concessao", /concedeu assinaturas/],
  ])(
    "concluir recusado pela função do banco (%s): mensagem clara, sem auditoria",
    async (r, msg) => {
      m.respostaRpc = r as string;
      await expect(concluir()).rejects.toThrow(msg as RegExp);
      expect(m.auditorias).toHaveLength(0);
    },
  );

  it("concluir: a função do banco apaga, fecha e audita (com quem executou)", async () => {
    await expect(concluir()).resolves.toEqual({
      ok: true,
      mudou: true,
      status: "concluida",
    });
    expect(m.rpcs).toEqual([
      {
        nome: "concluir_pedido_de_exclusao",
        args: { _pedido_id: ID, _ator: "admin-1", _ator_email: "admin@brizu.com.br" },
      },
    ]);
    expect(m.updates).toHaveLength(0);
    // a auditoria é gravada pela função do banco, na mesma transação
    expect(m.auditorias).toHaveLength(0);
  });

  it("concluir em corrida (a função diz que já fechou): nada muda e NÃO audita", async () => {
    m.respostaRpc = "cancelada";
    const r = await concluir();
    expect(r).toMatchObject({ ok: true, mudou: false, status: "cancelada" });
    expect(m.auditorias).toHaveLength(0);
  });

  it("pedido já fechado: idempotente, nada muda", async () => {
    m.status = "concluida";
    await expect(concluir()).resolves.toEqual({
      ok: true,
      mudou: false,
      status: "concluida",
    });
    expect(m.updates).toHaveLength(0);
  });

  it("cancelar: grava a desistência na mesma escrita, audita e não mexe em ban", async () => {
    await expect(cancelar()).resolves.toMatchObject({ mudou: true, status: "cancelada" });
    expect(m.updates).toEqual([
      { status: "cancelada", desistencia: "e-mail de 26/11", email: null, motivo: null },
    ]);
    expect(m.updateUserById).not.toHaveBeenCalled();
    expect(m.auditorias[0]).toMatchObject({
      action: "account_deletion.canceled",
      reason: "desistência: e-mail de 26/11",
    });
  });

  it("cancelar sem a referência da desistência é recusado", async () => {
    await expect(chamar(platformCancelarPedidoDeExclusao)).rejects.toThrow();
    expect(m.updates).toHaveLength(0);
  });

  it("cancelar em corrida: nada muda e NÃO audita", async () => {
    m.transicaoAfeta = false;
    await expect(cancelar()).resolves.toMatchObject({ mudou: false });
    expect(m.auditorias).toHaveLength(0);
  });
  it("concluir com resposta inesperada (não texto) é erro, não 'nada mudou'", async () => {
    m.respostaRpc = null as unknown as string;
    await expect(concluir()).rejects.toThrow(/inesperada/);
  });
  it("concluir com confirmação errada: recusa no SERVIDOR, sem chamar a função do banco", async () => {
    await expect(concluir("outra@pessoa.com")).rejects.toThrow(/não confere/);
    expect(m.rpcs).toHaveLength(0);
  });

  it("a confirmação ignora maiúsculas e espaços", async () => {
    await expect(concluir("  PESSOA@exemplo.com.br ")).resolves.toMatchObject({ mudou: true });
  });
});
