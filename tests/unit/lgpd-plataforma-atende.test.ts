/**
 * A plataforma responde o Pedido LGPD sem gestão com acesso (migração 20261124003480): a entrada, o segundo fator e a
 * leitura da resposta. Quem pode e quando é prova do banco: tests/sql/lgpd-plataforma-atende.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  drenar: vi.fn(),
  erro: vi.fn(),
  outrosLogs: vi.fn(),
  superAdmin: vi.fn(),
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
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: m.rpc, storage: {} },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: m.outrosLogs, warn: m.outrosLogs, error: m.erro },
}));
vi.mock("@/lib/lgpd/arquivos-lgpd.server", () => ({ drenarFila: m.drenar }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({ assertSuperAdmin: m.superAdmin }));

import { FALHA_PEDIDO, SEM_PERMISSAO } from "@/lib/lgpd/pedidos.functions";
import {
  abrirPedidoLgpdNaPlataforma,
  responderPedidoLgpdNaPlataforma,
} from "@/lib/lgpd/plataforma-atende.functions";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (fn: unknown, data: unknown) =>
  (fn as Chamada)({ data, context: { userId: "admin-1", claims: {} } });
const PEDIDO = "66666666-7777-4888-8999-000000000000";
const apagar = { pedidoId: PEDIDO, acao: "apagar", confirmacao: "ANONIMIZAR" };
const recusar = { pedidoId: PEDIDO, acao: "recusar", motivo: "Processo em andamento" };
const responde = (data: unknown) => m.rpc.mockResolvedValue({ data, error: null });

beforeEach(() => {
  vi.clearAllMocks();
  m.superAdmin.mockResolvedValue(undefined);
});

describe("a plataforma responde o pedido LGPD", () => {
  it("sem segundo fator ou sem o papel: nem chega ao banco", async () => {
    m.superAdmin.mockRejectedValue(new Error("mfa_required"));
    await expect(chamar(responderPedidoLgpdNaPlataforma, apagar)).rejects.toThrow("mfa_required");
    await expect(chamar(abrirPedidoLgpdNaPlataforma, { pedidoId: PEDIDO })).rejects.toThrow(
      "mfa_required",
    );
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("apagar: a palavra, o documento e a justificativa vão ao banco, e os arquivos saem", async () => {
    responde("anonimizado");
    const entrada = { ...apagar, conferencia: "documento", justificativa: "  Conta invadida  " };
    expect(await chamar(responderPedidoLgpdNaPlataforma, entrada)).toBe("anonimizado");
    expect(m.rpc).toHaveBeenCalledWith("lgpd_plataforma_atender", {
      _ator_id: "admin-1",
      _pedido_id: PEDIDO,
      _acao: "apagar",
      _conferencia: "documento",
      _motivo: undefined,
      _justificativa: "Conta invadida",
    });
    expect(m.drenar).toHaveBeenCalledTimes(1);
  });

  it("recusar, já respondido e gestão de volta: nada de arquivos", async () => {
    for (const r of ["recusado", "ja_respondido", "gestao_com_acesso"]) {
      responde(r);
      expect(await chamar(responderPedidoLgpdNaPlataforma, recusar)).toBe(r);
    }
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ _acao: "recusar", _motivo: recusar.motivo });
    expect(m.drenar).not.toHaveBeenCalled();
  });

  it("entrada errada não chega ao banco", async () => {
    for (const ruim of [
      { ...apagar, confirmacao: "apagar" },
      { ...apagar, conferencia: "pessoalmente" },
      { ...apagar, justificativa: "curta" },
      { ...recusar, motivo: "curto" },
      { ...recusar, acao: "outra" },
      { ...recusar, pedidoId: "1" },
    ])
      await expect(chamar(responderPedidoLgpdNaPlataforma, ruim)).rejects.toThrow();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("abrir: devolve o que a conferência precisa; resposta estranha é erro, nunca pedido vazio", async () => {
    const aberto = {
      situacao: "aberto",
      cliente: "Ana",
      final_do_telefone: "1234",
      origem: "telefone",
      conferencia: null,
      gestao_mudou_depois: true,
      outras_fichas: 0,
      atendidos: 0,
      horarios_sem_nome: 0,
    };
    responde(aberto);
    expect(await chamar(abrirPedidoLgpdNaPlataforma, { pedidoId: PEDIDO })).toEqual(aberto);
    responde({ situacao: "gestao_com_acesso" });
    expect(await chamar(abrirPedidoLgpdNaPlataforma, { pedidoId: PEDIDO })).toEqual({
      situacao: "gestao_com_acesso",
    });
    // sem dizer se houve bloqueio, a tela não pediria a justificativa
    for (const ruim of [null, {}, { ...aberto, gestao_mudou_depois: undefined }]) {
      responde(ruim);
      await expect(chamar(abrirPedidoLgpdNaPlataforma, { pedidoId: PEDIDO })).rejects.toThrow(
        FALHA_PEDIDO,
      );
    }
  });

  it("erro do banco: mensagem amigável, e o log só com o código", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Ana 1234" } });
    await expect(chamar(responderPedidoLgpdNaPlataforma, apagar)).rejects.toThrow(SEM_PERMISSAO);
    m.rpc.mockResolvedValue({ data: null, error: { code: "40001", message: "Ana 1234" } });
    await expect(chamar(responderPedidoLgpdNaPlataforma, apagar)).rejects.toThrow(FALHA_PEDIDO);
    responde("outra coisa");
    await expect(chamar(responderPedidoLgpdNaPlataforma, apagar)).rejects.toThrow(FALHA_PEDIDO);
    expect(JSON.stringify(m.erro.mock.calls)).not.toMatch(/Ana|1234/);
    expect(m.outrosLogs).not.toHaveBeenCalled();
    expect(m.drenar).not.toHaveBeenCalled();
  });
});
