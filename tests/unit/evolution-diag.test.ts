/**
 * Diagnóstico do webhook da Evolution (rota de operador):
 * - o reset regrava pela mesma regravação do botão "Status" (sob o lease da
 *   operação), só para a loja vinculada à instância; nunca grava direto;
 * - erros e a configuração lida saem sem o segredo do webhook.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  conferir: vi.fn(),
  setWebhook: vi.fn(),
  findWebhook: vi.fn(),
  getConnectionState: vi.fn(),
  buildWebhookUrl: vi.fn((i: string) => `http://host.docker.internal:3100/w/${i}`),
}));

vi.mock("@/lib/atendimento/evolution.server", () => ({
  findWebhook: m.findWebhook,
  setWebhook: m.setWebhook,
  buildWebhookUrl: m.buildWebhookUrl,
  getConnectionState: m.getConnectionState,
}));
vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  conferirWebhookEvolution: m.conferir,
  categoriaFalhaWebhook: (e: { status?: number }) =>
    typeof e?.status === "number" ? `provedor_${e.status}` : "falha_desconhecida",
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

import { diagnosticarWebhookEvolution } from "@/lib/atendimento/evolution-diag.server";

const LOJA = "11111111-1111-4111-8111-111111111111";
const SEGREDO = "segredo-de-teste-0123456789";

describe("diagnóstico do webhook da Evolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.sb = makeSupabaseMock({
      shops: [{ id: LOJA, whatsapp_instance_name: "dz23_111111111111411181111111" }],
    });
    m.getConnectionState.mockResolvedValue({ state: "open" });
    m.findWebhook.mockResolvedValue({
      enabled: true,
      url: "http://localhost:3100/w/dz23_111111111111411181111111",
      headers: { Authorization: `Bearer ${SEGREDO}` },
    });
    m.conferir.mockResolvedValue({ ok: true, situacao: "regravado" });
  });

  it("GET: mostra endereço e estado, sem os cabeçalhos gravados (o segredo)", async () => {
    const r = await diagnosticarWebhookEvolution("dz23_111111111111411181111111", false);
    expect(r).toMatchObject({
      instance: "dz23_111111111111411181111111",
      expectedUrl: "http://host.docker.internal:3100/w/dz23_111111111111411181111111",
      current: {
        enabled: true,
        url: "http://localhost:3100/w/dz23_111111111111411181111111",
        authHeaderPresent: true,
      },
    });
    expect(JSON.stringify(r)).not.toContain(SEGREDO);
    expect(JSON.stringify(r)).not.toContain("Bearer");
    expect(m.conferir).not.toHaveBeenCalled();
  });

  it.each([
    ["sem cabeçalhos", undefined],
    ["Authorization vazio", { authorization: "  " }],
    ["só outro cabeçalho", { "X-Outro": "x" }],
  ])("GET: webhook %s aparece como authHeaderPresent=false", async (_caso, headers) => {
    m.findWebhook.mockResolvedValueOnce({
      enabled: true,
      url: "http://x/w/dz23_111111111111411181111111",
      headers,
    });
    const r = await diagnosticarWebhookEvolution("dz23_111111111111411181111111", false);
    expect(r.current).toEqual({
      enabled: true,
      url: "http://x/w/dz23_111111111111411181111111",
      authHeaderPresent: false,
    });
  });

  it("POST: regrava pela regravação com lease da loja vinculada, nunca direto", async () => {
    const r = await diagnosticarWebhookEvolution("dz23_111111111111411181111111", true);
    expect(r.reset).toBe(true);
    expect(m.conferir).toHaveBeenCalledWith(LOJA);
    expect(m.setWebhook).not.toHaveBeenCalled();
  });

  it("POST com operação em curso: recusa (categoria), nada gravado", async () => {
    m.conferir.mockResolvedValueOnce({ ok: false, categoria: "operacao_em_andamento" });
    const r = await diagnosticarWebhookEvolution("dz23_111111111111411181111111", true);
    expect(r.reset).toBeUndefined();
    expect(r.setError).toBe("operacao_em_andamento");
  });

  it("POST para instância sem loja vinculada: nada gravado", async () => {
    const r = await diagnosticarWebhookEvolution("inst-alheia", true);
    expect(r.setError).toBe("sem_loja_vinculada");
    expect(m.conferir).not.toHaveBeenCalled();
  });

  it("erros do provedor saem só como categoria (nunca o texto, que pode ecoar o segredo)", async () => {
    const erro = Object.assign(new Error(`Evolution 500: Bearer ${SEGREDO}`), { status: 500 });
    m.getConnectionState.mockRejectedValueOnce(erro);
    m.findWebhook.mockRejectedValueOnce(erro);
    m.conferir.mockRejectedValueOnce(erro);
    const r = await diagnosticarWebhookEvolution("dz23_111111111111411181111111", true);
    expect(r).toMatchObject({
      connectionError: "provedor_500",
      findError: "provedor_500",
      setError: "provedor_500",
    });
    expect(JSON.stringify(r)).not.toContain(SEGREDO);
  });
});
