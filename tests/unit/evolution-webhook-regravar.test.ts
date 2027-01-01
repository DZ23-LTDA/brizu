/**
 * Regravar o webhook da instância conectada (botão "Status"):
 * - garantirWebhookDaInstancia: sem `forcar`, só regrava com endereço diferente,
 *   desligado ou ilegível; com `forcar`, regrava sempre (segredo trocado);
 * - evolutionConferirWebhook: só a dona principal; cada falha vira texto em
 *   português; o log leva só a categoria (nunca o segredo do webhook).
 * A corrida com logout/delete (lease) está em evolution-instance-self-heal.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  atual: null as null | { enabled?: boolean; url?: string; events?: string[] },
  findWebhook: vi.fn(),
  setWebhook: vi.fn(),
  buildWebhookUrl: vi.fn(),
  conferir: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/lib/conta/confirmacao", () => ({ requireConfirmacao: {} }));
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
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: m.warn, debug: vi.fn() },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  findWebhook: m.findWebhook,
  setWebhook: m.setWebhook,
  buildWebhookUrl: m.buildWebhookUrl,
  EVOLUTION_MUTATION_TIMEOUT_MS: 15_000,
}));
vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  conferirWebhookEvolution: m.conferir,
  // a mesma regra do módulo real (provada em evolution-instance-self-heal.test.ts)
  categoriaFalhaWebhook: (e: unknown) =>
    (e as { status?: unknown })?.status ? `provedor_${(e as { status: number }).status}` : "x",
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

const LOJA = "11111111-1111-4111-8111-111111111111";
const DONO = "u1";
const SEGREDO = "segredo-de-teste-0123456789";
const NOVA =
  "http://host.docker.internal:3100/api/public/evolution-webhook/dz23_111111111111411181111111";

import {
  evolutionConferirWebhook,
  garantirWebhookDaInstancia,
} from "@/lib/atendimento/evolution.functions";

const conferir = (userId = DONO) =>
  (evolutionConferirWebhook as unknown as (a: unknown) => Promise<Record<string, unknown>>)({
    data: { shopId: LOJA },
    context: { userId },
  });

describe("regravar o webhook da instância conectada", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.sb = makeSupabaseMock(
      {
        shops: [
          { id: LOJA, whatsapp_instance_name: "dz23_111111111111411181111111" },
          { id: "22222222-2222-4222-8222-222222222222", whatsapp_instance_name: null },
        ],
      },
      {
        rpc: {
          is_shop_primary_owner: (a) => (a as { _user_id?: string })._user_id === DONO,
          get_or_create_evolution_webhook_secret: () => SEGREDO,
        },
      },
    );
    m.buildWebhookUrl.mockImplementation(
      (i: string) => `http://host.docker.internal:3100/api/public/evolution-webhook/${i}`,
    );
    m.findWebhook.mockImplementation(async () => m.atual);
    m.setWebhook.mockResolvedValue({});
  });

  describe("garantirWebhookDaInstancia", () => {
    it("endereço antigo (localhost): regrava com a URL nova e o segredo da loja", async () => {
      m.atual = {
        enabled: true,
        url: "http://localhost:3100/api/public/evolution-webhook/dz23_111111111111411181111111",
      };
      await expect(garantirWebhookDaInstancia("dz23_111111111111411181111111", LOJA)).resolves.toBe(
        "regravado",
      );
      expect(m.setWebhook).toHaveBeenCalledWith(
        "dz23_111111111111411181111111",
        NOVA,
        { Authorization: `Bearer ${SEGREDO}` },
        15_000,
      );
    });

    it("sem o aviso de mensagem apagada (assinatura antiga): regrava", async () => {
      m.atual = { enabled: true, url: NOVA, events: ["MESSAGES_UPSERT"] };
      await expect(garantirWebhookDaInstancia("dz23_111111111111411181111111", LOJA)).resolves.toBe(
        "regravado",
      );
    });

    it("endereço certo e ativo: não regrava", async () => {
      m.atual = { enabled: true, url: NOVA, events: ["MESSAGES_DELETE"] };
      await expect(garantirWebhookDaInstancia("dz23_111111111111411181111111", LOJA)).resolves.toBe(
        "ok",
      );
      expect(m.setWebhook).not.toHaveBeenCalled();
    });

    it("desligado ou ilegível: regrava", async () => {
      m.atual = { enabled: false, url: NOVA };
      await expect(garantirWebhookDaInstancia("dz23_111111111111411181111111", LOJA)).resolves.toBe(
        "regravado",
      );
      m.findWebhook.mockRejectedValueOnce(new Error("timeout"));
      await expect(garantirWebhookDaInstancia("dz23_111111111111411181111111", LOJA)).resolves.toBe(
        "regravado",
      );
      expect(m.setWebhook).toHaveBeenCalledTimes(2);
    });

    it("tempo-limite: o da sincronização (curto) quando pedido", async () => {
      m.atual = null;
      await garantirWebhookDaInstancia("dz23_111111111111411181111111", LOJA, {
        forcar: true,
        timeoutMs: 5_000,
      });
      expect(m.setWebhook).toHaveBeenCalledWith(
        "dz23_111111111111411181111111",
        NOVA,
        expect.any(Object),
        5_000,
      );
    });

    it("forcar: regrava mesmo com o endereço certo (o segredo no provedor não é legível)", async () => {
      m.atual = { enabled: true, url: NOVA };
      await expect(
        garantirWebhookDaInstancia("dz23_111111111111411181111111", LOJA, { forcar: true }),
      ).resolves.toBe("regravado");
      expect(m.findWebhook).not.toHaveBeenCalled();
      expect(m.setWebhook).toHaveBeenCalledTimes(1);
    });
  });

  describe("evolutionConferirWebhook (botão Status)", () => {
    it("a dona: conferido e regravado sob o lease", async () => {
      m.conferir.mockResolvedValueOnce({ ok: true, situacao: "regravado" });
      await expect(conferir()).resolves.toEqual({ ok: true, situacao: "regravado" });
      expect(m.conferir).toHaveBeenCalledWith(LOJA);
    });

    it("quem não é a dona principal: recusado em português, nada tocado", async () => {
      const r = await conferir("outra-pessoa");
      expect(r).toEqual({
        ok: false,
        error: "Só a dona principal do estabelecimento pode atualizar o webhook do WhatsApp.",
      });
      expect(m.conferir).not.toHaveBeenCalled();
    });

    it.each([
      ["operacao_em_andamento", /Outra operação do WhatsApp está em andamento/],
      ["vinculo_mudou", /mudou enquanto conferíamos/],
      ["sem_instancia", /ainda não tem WhatsApp vinculado/],
      ["base_invalida", /^EVOLUTION_WEBHOOK_BASE_URL inválida no servidor/],
      ["provedor_500", /^Não foi possível atualizar o webhook do WhatsApp/],
    ])("falha %s vira texto claro", async (categoria, texto) => {
      m.conferir.mockResolvedValueOnce({ ok: false, categoria });
      const r = await conferir();
      expect(r.ok).toBe(false);
      expect(String(r.error)).toMatch(texto);
      expect(m.warn).toHaveBeenCalledWith("[evolution] conferir webhook falhou", {
        shopId: LOJA,
        categoria,
      });
    });

    it("erro do provedor com o segredo no texto não vai para o log nem para a tela", async () => {
      const erro = Object.assign(new Error(`Evolution /webhook/set 500: Bearer ${SEGREDO}`), {
        status: 500,
      });
      m.conferir.mockRejectedValueOnce(erro);
      const r = await conferir();
      expect(r).toEqual({
        ok: false,
        error: "Não foi possível atualizar o webhook do WhatsApp. Tente de novo em instantes.",
      });
      expect(JSON.stringify(m.warn.mock.calls)).not.toContain(SEGREDO);
    });
  });
});
