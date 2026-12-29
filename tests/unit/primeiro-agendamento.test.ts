import { beforeEach, describe, expect, it, vi } from "vitest";

/** 1.281: os quatro casos do "já recebeu agendamento de cliente": link, WhatsApp, só a equipe e falha. */
const m = vi.hoisted(() => ({
  gere: true as boolean,
  tabelas: {} as Record<string, { count: number | null; error: unknown }>,
  lidas: [] as string[],
}));

vi.mock("@tanstack/react-start", () => {
  const fabrica = () => {
    let valida = (d: unknown) => d;
    const c = {
      middleware: () => c,
      validator: (v: (d: unknown) => unknown) => {
        valida = v;
        return c;
      },
      handler: (h: (a: unknown) => unknown) => (a: { data: unknown; context: unknown }) =>
        h({ data: valida(a.data), context: a.context }),
    };
    return c;
  };
  return { createServerFn: fabrica };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (tabela: string) => {
      m.lidas.push(tabela);
      const q = {
        select: () => q,
        eq: () => q,
        then: (ok: (v: unknown) => unknown) => Promise.resolve(m.tabelas[tabela]).then(ok),
      };
      return q;
    },
  },
}));

import { jaRecebeuAgendamentoDeCliente } from "@/lib/loja/primeiro-agendamento.functions";

const chamar = () =>
  (jaRecebeuAgendamentoDeCliente as unknown as (a: unknown) => Promise<{ ja: boolean }>)({
    data: { shopId: "11111111-1111-4111-8111-111111111111" },
    context: {
      userId: "u1",
      supabase: { rpc: () => Promise.resolve({ data: m.gere, error: null }) },
    },
  });

const nada = { count: 0, error: null };
beforeEach(() => {
  m.gere = true;
  m.lidas = [];
  m.tabelas = { marketplace_analytics: nada, domain_events: nada };
});

describe("jaRecebeuAgendamentoDeCliente", () => {
  it("pelo link: sim", async () => {
    m.tabelas.marketplace_analytics = { count: 1, error: null };
    expect(await chamar()).toEqual({ ja: true });
  });

  it("pelo WhatsApp: sim, mesmo com a outra leitura falhando", async () => {
    m.tabelas.domain_events = { count: 2, error: null };
    m.tabelas.marketplace_analytics = { count: null, error: { code: "X" } };
    expect(await chamar()).toEqual({ ja: true });
  });

  it("só lançamento da equipe (nenhum dos dois rastros): não", async () => {
    expect(await chamar()).toEqual({ ja: false });
  });

  it('falha numa leitura sem nenhum sim: erro, nunca um "não"', async () => {
    m.tabelas.domain_events = { count: null, error: { code: "X" } };
    await expect(chamar()).rejects.toThrow("Não foi possível conferir agora.");
  });

  it("quem não gerencia é recusado antes de qualquer leitura do servidor", async () => {
    m.gere = false;
    await expect(chamar()).rejects.toThrow("forbidden");
    expect(m.lidas).toEqual([]);
  });
});
