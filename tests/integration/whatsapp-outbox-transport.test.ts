import { beforeEach, describe, expect, it, vi } from "vitest";
import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import { sendText } from "@/lib/atendimento/whatsapp-hub.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import { makeSupabaseMock } from "../setup/supabase-mock";
const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  evolution: vi.fn(),
  meta: vi.fn(),
  /** o número ainda é da pessoa da ficha? (3447) */
  recebe: true,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendTextForShop: state.evolution }));
vi.mock("@/lib/atendimento/meta-whatsapp.server", () => ({ sendMetaText: state.meta }));
vi.mock("@/lib/infra/secrets.server", async (original) => ({
  ...(await original<typeof import("@/lib/infra/secrets.server")>()),
  // envelope sintético "enc:<segredo>"
  decryptSecret: async (v: string | null | undefined) =>
    v?.startsWith("enc:") ? v.slice(4) : null,
}));
const usarProvedor = (provider: string) => {
  state.sb!.tabelas.shops!.find((l) => l.id === "shop-a")!.active_whatsapp_provider = provider;
};
beforeEach(() => {
  vi.clearAllMocks();
  state.recebe = true;
  state.evolution.mockResolvedValue({ sent: true, externalId: "receipt-a" });
  state.meta.mockResolvedValue({ sent: true, messageId: "receipt-a" });
  // mock único em modo estrito: a loja e a config do provedor vêm das tabelas,
  // achadas pelos filtros reais (id da loja; loja + provedor + tipo)
  state.sb = makeSupabaseMock(
    {
      shops: [
        { id: "shop-a", active_whatsapp_provider: "evolution", whatsapp_status: "connected" },
        { id: "shop-b", active_whatsapp_provider: "meta", whatsapp_status: "connected" },
      ],
      integration_providers: [
        {
          shop_id: "shop-a",
          provider: "cloud_api",
          kind: "whatsapp",
          enabled: true,
          config: { phone_number_id: "synthetic" },
          secret_refs: { access_token: "synthetic-test-only" },
        },
        {
          shop_id: "shop-b",
          provider: "cloud_api",
          kind: "whatsapp",
          enabled: true,
          config: { phone_number_id: "outra-loja" },
          secret_refs: { access_token: "outra-loja-test-only" },
        },
      ],
    },
    { gravar: true, rpc: { brizu_numero_recebe: () => state.recebe } },
  );
});
const input = {
  to: "synthetic",
  text: "fixture",
  shopId: "shop-a",
  deliveryRetries: 0,
  finalidade: OPERACIONAL,
};
describe("WhatsApp outbox transport acknowledgements", () => {
  it("ataque: número que saiu da conta não recebe nada do hub, por nenhum provedor", async () => {
    state.recebe = false;
    for (const provedor of ["evolution", "meta"]) {
      usarProvedor(provedor);
      await expect(sendText(input)).rejects.toThrow("numero_saiu_da_conta");
    }
    expect(state.evolution).not.toHaveBeenCalled();
    expect(state.meta).not.toHaveBeenCalled();
  });
  it("sends exactly once through Evolution with transport retries disabled", async () => {
    await expect(sendText(input)).resolves.toEqual({ id: "receipt-a", status: "sent" });
    expect(state.evolution).toHaveBeenCalledOnce();
    expect(state.evolution).toHaveBeenCalledWith("shop-a", "synthetic", "fixture", {
      finalidade: OPERACIONAL,
      retries: 0,
    });
  });
  it("keeps the historical default retry behavior for other callers", async () => {
    await sendText({
      to: "synthetic",
      text: "fixture",
      shopId: "shop-a",
      finalidade: OPERACIONAL,
    });
    expect(state.evolution).toHaveBeenCalledWith("shop-a", "synthetic", "fixture", {
      finalidade: OPERACIONAL,
    });
  });
  it("rejects a definitive pre-send missing provider without claiming delivery", async () => {
    state.evolution.mockResolvedValue({ sent: false, skipped: "provider_not_configured" });
    await expect(sendText(input)).rejects.toThrow("whatsapp_evolution_delivery_failed");
  });
  it.each([{ sent: false, skipped: "send_error" }, { sent: true }])(
    "preserves an uncertain Evolution outcome for reconciliation: %j",
    async (result) => {
      state.evolution.mockResolvedValue(result);
      await expect(sendText(input)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    },
  );
  it("Meta recusou (4xx) pelo outbox: falha definitiva, não incerta (nada saiu)", async () => {
    usarProvedor("meta");
    state.meta.mockResolvedValue({ sent: false, error: "recusado", incerto: false });
    const erro = await sendText(input).catch((e: unknown) => e);
    expect(erro).not.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(String(erro)).toContain("whatsapp_meta_delivery_failed");
  });
  it.each([{ sent: false, error: "untrusted provider response", incerto: true }, { sent: true }])(
    "preserves an uncertain Meta outcome without exposing the response: %j",
    async (result) => {
      usarProvedor("meta");
      state.meta.mockResolvedValue(result);
      await expect(sendText(input)).rejects.toThrow("outbox_delivery_uncertain");
    },
  );
  it("Meta: usa a config da PRÓPRIA loja (não a de outra loja com Meta)", async () => {
    usarProvedor("meta");
    await expect(sendText(input)).resolves.toEqual({ id: "receipt-a", status: "sent" });
    expect(state.meta).toHaveBeenCalledWith({
      phoneNumberId: "synthetic",
      accessToken: "synthetic-test-only",
      to: "synthetic",
      text: "fixture",
    });
    expect(state.evolution).not.toHaveBeenCalled();
  });
  it("Meta: usa o token cifrado (credentials_enc), não o texto puro legado", async () => {
    usarProvedor("meta");
    const linha = state.sb!.tabelas.integration_providers!.find((l) => l.shop_id === "shop-a")!;
    linha.credentials_enc = { accessToken: "enc:token-cifrado-test-only" };
    await sendText(input);
    expect(state.meta).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "token-cifrado-test-only" }),
    );
  });
  it("Meta com envelope que não decifra: recusa sem cair no texto puro legado", async () => {
    usarProvedor("meta");
    const linha = state.sb!.tabelas.integration_providers!.find((l) => l.shop_id === "shop-a")!;
    linha.credentials_enc = { accessToken: "quebrado" };
    await expect(sendText(input)).rejects.toThrow("O token da Meta salvo não pôde ser lido");
    expect(state.meta).not.toHaveBeenCalled();
  });
  it("Meta sem token nenhum: recusa sem enviar", async () => {
    usarProvedor("meta");
    const linha = state.sb!.tabelas.integration_providers!.find((l) => l.shop_id === "shop-a")!;
    linha.secret_refs = {};
    await expect(sendText(input)).rejects.toThrow("Meta Cloud API não configurada");
    expect(state.meta).not.toHaveBeenCalled();
  });
  it("Meta desativada na loja: recusa sem enviar", async () => {
    usarProvedor("meta");
    state.sb!.tabelas.integration_providers!.find((l) => l.shop_id === "shop-a")!.enabled = false;
    await expect(sendText(input)).rejects.toThrow("Meta Cloud API não configurada");
    expect(state.meta).not.toHaveBeenCalled();
  });
  it("falha ao ler a loja: erro definitivo sem enviar por nenhum provedor", async () => {
    state.sb = makeSupabaseMock(
      { shops: [] },
      {
        gravar: true,
        rpc: { brizu_numero_recebe: () => true },
        erros: { "shops.select": { message: "timeout", code: "57014" } },
      },
    );
    await expect(sendText(input)).rejects.toThrow("whatsapp_shop_read_failed");
    expect(state.evolution).not.toHaveBeenCalled();
    expect(state.meta).not.toHaveBeenCalled();
  });
  it("loja inexistente: recusa sem enviar", async () => {
    await expect(sendText({ ...input, shopId: "shop-z" })).rejects.toThrow("loja não encontrada");
    expect(state.evolution).not.toHaveBeenCalled();
  });
});
