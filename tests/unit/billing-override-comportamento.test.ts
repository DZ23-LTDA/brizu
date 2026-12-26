/**
 * Override administrativo de plano — CONTRATO DE CHAMADA do lado do servidor
 * (correção 11): a server function só autoriza (super_admin), chama UMA RPC
 * (brizu_criar_override) com os argumentos certos e nunca grava a loja direto.
 * Substitui as asserções de texto sobre billing-override.functions.ts de
 * tests/unit/carencia-lembretes.test.ts.
 *
 * NÃO prova a transação da RPC (registro + loja + auditoria + rollback): isso
 * vive no SQL e é provado no banco por scripts/provas/prova-override-trial.sql
 * (migração 20261124001520), fora do vitest.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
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
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { createOverride } from "@/lib/plataforma/billing-override.functions";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const DADOS = {
  shop_id: LOJA,
  new_plan: "pro",
  source: "manual",
  action: "grant",
  reason: "cortesia",
  amount_cents: 0,
  expires_at: "2027-01-01T00:00:00Z",
};
const chamar = (sessao: unknown, data: unknown = DADOS, aal = "aal2") =>
  (createOverride as unknown as (a: unknown) => Promise<Record<string, unknown>>)({
    data,
    context: { supabase: sessao, userId: "admin-1", claims: { aal } },
  });
const sessao = (superAdmin: boolean) =>
  makeSupabaseMock({}, { gravar: true, rpc: { has_role: () => superAdmin } });

beforeEach(() => {
  estado.admin = makeSupabaseMock(
    { shops: [{ id: LOJA, plan: "starter" }], subscription_overrides: [] },
    { gravar: true, rpc: { brizu_criar_override: () => ({ id: "ov-1", shop_id: LOJA }) } },
  );
});

describe("override administrativo", () => {
  it("grava pela RPC transacional, com quem concedeu, sem tocar shops direto", async () => {
    const r = await chamar(sessao(true));
    expect(r).toEqual({ override: { id: "ov-1", shop_id: LOJA } });
    expect(estado.admin!.chamadasRpc).toEqual([
      {
        nome: "brizu_criar_override",
        args: {
          _shop_id: LOJA,
          _new_plan: "pro",
          _source: "manual",
          _action: "grant",
          _reason: "cortesia",
          _amount_cents: 0,
          _expires_at: "2027-01-01T00:00:00Z",
          _granted_by: "admin-1",
        },
      },
    ]);
    expect(estado.admin!.chamadas).toEqual([]);
    expect(estado.admin!.tabelas.shops).toEqual([{ id: LOJA, plan: "starter" }]);
  });

  it("RPC falhou ou não devolveu o override: erro (nada é dado como gravado)", async () => {
    for (const resposta of [
      { data: null, error: { message: "violou", code: "23514" } },
      { data: null, error: null },
    ]) {
      estado.admin = makeSupabaseMock(
        {},
        { gravar: true, rpc: { brizu_criar_override: () => resposta } },
      );
      await expect(chamar(sessao(true))).rejects.toThrow("billing_override_falhou");
    }
  });

  it("só super_admin", async () => {
    await expect(chamar(sessao(false))).rejects.toThrow("Forbidden: super_admin only");
    expect(estado.admin!.chamadasRpc).toEqual([]);
  });

  it("super_admin sem o segundo fator (aal1): recusado no servidor, nada gravado", async () => {
    // sem aal2 o servidor consulta o papel (service_role) para escolher a mensagem
    estado.admin = makeSupabaseMock({}, { gravar: true, rpc: { has_role: () => true } });
    await expect(chamar(sessao(true), DADOS, "aal1")).rejects.toThrow("mfa_required");
    // só a consulta do papel; o override não é gravado
    expect(estado.admin!.chamadasRpc.map((c) => c.nome)).toEqual(["has_role"]);
  });
});
