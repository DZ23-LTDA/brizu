/**
 * Trava durável do envio do WhatsApp por (loja, externalId) — migração
 * 20261124001900. O hub reserva a chave ANTES do POST; replay devolve o recibo
 * gravado; reserva em andamento (ou desfecho incerto) não reenvia; só a falha
 * definitiva libera a chave. As três RPCs são simuladas como a migração as
 * define (mesmas transições), sobre a tabela `whatsapp_envios` do mock.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendText } from "@/lib/whatsapp-hub.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import { makeSupabaseMock } from "../setup/supabase-mock";
import { conferirAprovacaoEnvio, emitirAprovacaoEnvio } from "@/lib/sofia-envio-whatsapp.server";

const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  evolution: vi.fn(),
  meta: vi.fn(),
  reservaFalha: false,
  incertoFalha: false,
  inicioFalha: false,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));
vi.mock("@/lib/evolution.server", () => ({ sendTextForShop: state.evolution }));
vi.mock("@/lib/meta-whatsapp.server", () => ({ sendMetaText: state.meta }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

type Envio = {
  shop_id: string;
  external_id: string;
  situacao: "reservado" | "enviando" | "enviado" | "falhou" | "incerto";
  provider_message_id: string | null;
  tentativas?: number;
  /** ms desde a reserva (simula reservado_em); 10 min ou mais = vencida */
  idadeMs?: number;
};
const DEZ_MIN = 10 * 60_000;
const envios: Envio[] = [];
const achar = (shop: string, chave: string) =>
  envios.find((e) => e.shop_id === shop && e.external_id === chave.trim());

// as três funções da migração, com as mesmas transições
const RPCS = {
  brizu_whatsapp_reservar_envio: (a: unknown) => {
    if (state.reservaFalha) return { data: null, error: { message: "rede" } };
    const { _shop_id, _external_id } = a as { _shop_id: string; _external_id: string };
    const e = achar(_shop_id, _external_id);
    if (!e) {
      envios.push({
        shop_id: _shop_id,
        external_id: _external_id.trim(),
        situacao: "reservado",
        provider_message_id: null,
        tentativas: 1,
      });
      return [{ situacao: "reservado", provider_message_id: null, tentativa: 1 }];
    }
    if (e.situacao === "enviado")
      return [{ situacao: "enviado", provider_message_id: e.provider_message_id }];
    if (e.situacao === "falhou" || (e.situacao === "reservado" && (e.idadeMs ?? 0) >= DEZ_MIN)) {
      e.situacao = "reservado";
      e.idadeMs = 0;
      e.tentativas = (e.tentativas ?? 1) + 1;
      return [{ situacao: "reservado", provider_message_id: null, tentativa: e.tentativas }];
    }
    return [{ situacao: "em_andamento", provider_message_id: null }];
  },
  brizu_whatsapp_concluir_envio: (a: unknown) => {
    const { _shop_id, _external_id, _provider_message_id } = a as Record<string, string>;
    const e = achar(_shop_id, _external_id)!;
    e.situacao = "enviado";
    e.provider_message_id = _provider_message_id;
    return true;
  },
  brizu_whatsapp_iniciar_envio: (a: unknown) => {
    const { _shop_id, _external_id, _tentativa } = a as Record<string, unknown>;
    if (state.inicioFalha) {
      // a transição É gravada, mas a resposta se perde (erro ambíguo)
      const e = achar(String(_shop_id), String(_external_id));
      if (e && e.situacao === "reservado") e.situacao = "enviando";
      return { data: null, error: { message: "timeout" } };
    }
    const e = achar(String(_shop_id), String(_external_id));
    if (!e || e.situacao !== "reservado") return false;
    if ((e.tentativas ?? 1) !== _tentativa || (e.idadeMs ?? 0) >= DEZ_MIN) return false;
    e.situacao = "enviando";
    return true;
  },
  brizu_whatsapp_marcar_incerto: (a: unknown) => {
    if (state.incertoFalha) return { data: null, error: { message: "rede" } };
    const { _shop_id, _external_id } = a as Record<string, string>;
    const e = achar(_shop_id, _external_id);
    if (!e || (e.situacao !== "reservado" && e.situacao !== "enviando")) return null;
    e.situacao = "incerto";
    return true;
  },
  brizu_whatsapp_liberar_envio: (a: unknown) => {
    const { _shop_id, _external_id } = a as Record<string, string>;
    const e = achar(_shop_id, _external_id);
    if (!e || (e.situacao !== "reservado" && e.situacao !== "enviando")) return null;
    e.situacao = "falhou";
    return true;
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  envios.length = 0;
  state.reservaFalha = false;
  state.incertoFalha = false;
  state.inicioFalha = false;
  state.evolution.mockResolvedValue({ sent: true, externalId: "recibo-1" });
  state.meta.mockResolvedValue({ sent: true, messageId: "recibo-meta" });
  state.sb = makeSupabaseMock(
    {
      shops: [
        { id: "shop-a", active_whatsapp_provider: "evolution", whatsapp_status: "connected" },
        { id: "shop-b", active_whatsapp_provider: "evolution", whatsapp_status: "connected" },
        { id: "shop-m", active_whatsapp_provider: "meta", whatsapp_status: "connected" },
      ],
      integration_providers: [
        {
          shop_id: "shop-m",
          provider: "cloud_api",
          kind: "whatsapp",
          enabled: true,
          config: { phone_number_id: "synthetic" },
          secret_refs: { access_token: "synthetic-test-only" },
        },
      ],
    },
    { gravar: true, rpc: RPCS },
  );
});

const envio = (extra: Record<string, unknown> = {}) => ({
  to: "5511900000000",
  text: "Obrigado pela avaliação!",
  shopId: "shop-a",
  externalId: "review-reply:r1",
  ...extra,
});

describe("trava durável do envio pelo externalId", () => {
  it("dois envios simultâneos com a mesma chave: UM POST", async () => {
    // o 1º fica no meio do POST (provedor ainda não respondeu) quando o 2º
    // chega — o duplo clique ou o retry durante o envio
    let responder!: (v: unknown) => void;
    state.evolution.mockImplementationOnce(() => new Promise((resolve) => (responder = resolve)));
    const primeiro = sendText(envio());
    await vi.waitFor(() => expect(state.evolution).toHaveBeenCalledOnce());
    await expect(sendText(envio())).rejects.toThrow("whatsapp_envio_em_andamento");
    responder({ sent: true, externalId: "recibo-1" });
    await expect(primeiro).resolves.toEqual({ id: "recibo-1", status: "sent" });
    expect(state.evolution).toHaveBeenCalledOnce();
    expect(achar("shop-a", "review-reply:r1")).toMatchObject({
      situacao: "enviado",
      provider_message_id: "recibo-1",
    });
  });

  it("pelo outbox (deliveryRetries 0), o envio em andamento é incerto, não falha", async () => {
    envios.push({
      shop_id: "shop-a",
      external_id: "event-1",
      situacao: "reservado",
      provider_message_id: null,
    });
    await expect(
      sendText(envio({ externalId: "event-1", deliveryRetries: 0 })),
    ).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(state.evolution).not.toHaveBeenCalled();
  });

  it("replay depois do envio: devolve o recibo gravado sem novo POST", async () => {
    await expect(sendText(envio())).resolves.toEqual({ id: "recibo-1", status: "sent" });
    state.evolution.mockResolvedValue({ sent: true, externalId: "recibo-2" });
    await expect(sendText(envio())).resolves.toEqual({ id: "recibo-1", status: "sent" });
    expect(state.evolution).toHaveBeenCalledOnce();
  });

  it("falha definitiva (sem provedor): libera e a próxima tentativa envia", async () => {
    state.evolution.mockResolvedValueOnce({ sent: false, skipped: "provider_not_configured" });
    await expect(sendText(envio())).rejects.toThrow("whatsapp_evolution_delivery_failed");
    expect(achar("shop-a", "review-reply:r1")!.situacao).toBe("falhou");
    await expect(sendText(envio())).resolves.toEqual({ id: "recibo-1", status: "sent" });
    expect(state.evolution).toHaveBeenCalledTimes(2);
  });

  it("desfecho incerto (send_error): fica incerto e nada é reenviado", async () => {
    state.evolution.mockResolvedValueOnce({ sent: false, skipped: "send_error" });
    await expect(sendText(envio())).rejects.toThrow("whatsapp_evolution_delivery_failed");
    expect(achar("shop-a", "review-reply:r1")!.situacao).toBe("incerto");
    await expect(sendText(envio())).rejects.toThrow("whatsapp_envio_em_andamento");
    expect(state.evolution).toHaveBeenCalledOnce();
  });

  it("Meta recusou (4xx): libera; Meta incerta (rede/5xx): a reserva fica", async () => {
    state.meta.mockResolvedValueOnce({ sent: false, error: "recusado", incerto: false });
    await expect(sendText(envio({ shopId: "shop-m" }))).rejects.toThrow(
      "whatsapp_meta_delivery_failed",
    );
    expect(achar("shop-m", "review-reply:r1")!.situacao).toBe("falhou");

    state.meta.mockResolvedValueOnce({ sent: false, error: "rede", incerto: true });
    await expect(sendText(envio({ shopId: "shop-m" }))).rejects.toThrow(
      "whatsapp_meta_delivery_failed",
    );
    expect(achar("shop-m", "review-reply:r1")!.situacao).toBe("incerto");
    await expect(sendText(envio({ shopId: "shop-m" }))).rejects.toThrow(
      "whatsapp_envio_em_andamento",
    );
    expect(state.meta).toHaveBeenCalledTimes(2);
  });

  it("reserva vencida (processo caiu, 10 min sem desfecho): é retomada e envia", async () => {
    envios.push({
      shop_id: "shop-a",
      external_id: "review-reply:r1",
      situacao: "reservado",
      provider_message_id: null,
      idadeMs: DEZ_MIN,
    });
    await expect(sendText(envio())).resolves.toEqual({ id: "recibo-1", status: "sent" });
    expect(state.evolution).toHaveBeenCalledOnce();
  });

  it("cerca: a chamada atrasada cuja reserva venceu e foi retomada NÃO envia", async () => {
    // a 1ª chamada reservou (tentativa 1) e demorou; a reserva venceu e uma 2ª
    // chamada a retomou (tentativa 2) e enviou
    let liberarPrimeira!: () => void;
    const pausa = new Promise<void>((r) => (liberarPrimeira = r));
    const reservar = RPCS.brizu_whatsapp_reservar_envio;
    let chamadas = 0;
    state.sb!.rpc = ((nome: string, args: unknown) => {
      if (nome === "brizu_whatsapp_reservar_envio" && chamadas++ === 0) {
        const r = reservar(args);
        // envelhece a reserva e deixa a 1ª esperando antes do início
        achar("shop-a", "review-reply:r1")!.idadeMs = DEZ_MIN;
        return pausa.then(() => ({ data: r, error: null }));
      }
      const f = (RPCS as Record<string, (a: unknown) => unknown>)[nome];
      const v = f(args);
      return Promise.resolve(
        v && typeof v === "object" && "error" in (v as object) ? v : { data: v, error: null },
      );
    }) as NonNullable<typeof state.sb>["rpc"];
    const primeira = sendText(envio());
    await vi.waitFor(() => expect(chamadas).toBe(1));
    await expect(sendText(envio())).resolves.toEqual({ id: "recibo-1", status: "sent" });
    liberarPrimeira();
    await expect(primeira).rejects.toThrow("whatsapp_envio_em_andamento");
    expect(state.evolution).toHaveBeenCalledOnce();
  });

  it("falha ao gravar o incerto: a chave fica 'enviando' e não vence (sem reenvio)", async () => {
    state.incertoFalha = true;
    state.evolution.mockResolvedValueOnce({ sent: false, skipped: "send_error" });
    await expect(sendText(envio())).rejects.toThrow("whatsapp_evolution_delivery_failed");
    const e = achar("shop-a", "review-reply:r1")!;
    expect(e.situacao).toBe("enviando");
    e.idadeMs = 24 * 60 * 60_000;
    await expect(sendText(envio())).rejects.toThrow("whatsapp_envio_em_andamento");
    expect(state.evolution).toHaveBeenCalledOnce();
  });

  it("erro ambíguo ao iniciar: não envia, não libera; a chave fica incerta (um só POST depois)", async () => {
    state.inicioFalha = true;
    await expect(sendText(envio({ deliveryRetries: 0 }))).rejects.toBeInstanceOf(
      OutboxDeliveryUncertainError,
    );
    expect(state.evolution).not.toHaveBeenCalled();
    expect(achar("shop-a", "review-reply:r1")!.situacao).toBe("incerto");
    state.inicioFalha = false;
    await expect(sendText(envio())).rejects.toThrow("whatsapp_envio_em_andamento");
    expect(state.evolution).not.toHaveBeenCalled();
  });

  it("incerto não vence: nem depois de muito tempo é reenviado sozinho", async () => {
    envios.push({
      shop_id: "shop-a",
      external_id: "review-reply:r1",
      situacao: "incerto",
      provider_message_id: null,
      idadeMs: 24 * 60 * 60_000,
    });
    await expect(sendText(envio())).rejects.toThrow("whatsapp_envio_em_andamento");
    expect(state.evolution).not.toHaveBeenCalled();
  });

  it("enviado sem recibo do provedor: incerto (não reenvia depois)", async () => {
    state.evolution.mockResolvedValueOnce({ sent: true });
    await sendText(envio());
    expect(achar("shop-a", "review-reply:r1")!.situacao).toBe("incerto");
    await expect(sendText(envio())).rejects.toThrow("whatsapp_envio_em_andamento");
    expect(state.evolution).toHaveBeenCalledOnce();
  });

  it("pelo outbox, recusa da Meta é falha definitiva e libera a chave", async () => {
    state.meta.mockResolvedValueOnce({ sent: false, error: "recusado", incerto: false });
    const erro = await sendText(envio({ shopId: "shop-m", deliveryRetries: 0 })).catch(
      (e: unknown) => e,
    );
    expect(erro).not.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(achar("shop-m", "review-reply:r1")!.situacao).toBe("falhou");
  });

  it("motivo desconhecido da Evolution: incerto (só a lista fechada libera)", async () => {
    state.evolution.mockResolvedValueOnce({ sent: false, skipped: "motivo_novo" });
    await expect(sendText(envio({ deliveryRetries: 0 }))).rejects.toBeInstanceOf(
      OutboxDeliveryUncertainError,
    );
    expect(achar("shop-a", "review-reply:r1")!.situacao).toBe("incerto");
  });

  it.each(["not_connected", "no_instance", "status_superseded:geracao"])(
    "Evolution antes do POST (%s): libera a chave",
    async (motivo) => {
      state.evolution.mockResolvedValueOnce({ sent: false, skipped: motivo });
      await expect(sendText(envio({ deliveryRetries: 0 }))).rejects.toThrow(
        "whatsapp_evolution_delivery_failed",
      );
      expect(achar("shop-a", "review-reply:r1")!.situacao).toBe("falhou");
    },
  );

  it("Meta 429 (limite): nada saiu, libera a chave e é erro comum", async () => {
    state.meta.mockResolvedValueOnce({
      sent: false,
      error: "limite",
      incerto: false,
      limite: true,
    });
    const erro = await sendText(envio({ shopId: "shop-m", deliveryRetries: 0 })).catch(
      (e: unknown) => e,
    );
    expect(erro).not.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(String(erro)).toContain("whatsapp_meta_limite");
    expect(achar("shop-m", "review-reply:r1")!.situacao).toBe("falhou");
  });

  it("exceção do adaptador da Evolution: incerto (o POST pode ter saído)", async () => {
    state.evolution.mockRejectedValueOnce(new Error("socket hang up"));
    await expect(sendText(envio({ deliveryRetries: 0 }))).rejects.toBeInstanceOf(
      OutboxDeliveryUncertainError,
    );
    expect(achar("shop-a", "review-reply:r1")!.situacao).toBe("incerto");
  });

  it("sem conseguir reservar, nada é enviado", async () => {
    state.reservaFalha = true;
    await expect(sendText(envio())).rejects.toThrow("whatsapp_envio_reserva_falhou");
    expect(state.evolution).not.toHaveBeenCalled();
  });

  it("a mesma chave em lojas diferentes são envios diferentes", async () => {
    await sendText(envio());
    await sendText(envio({ shopId: "shop-b" }));
    expect(state.evolution).toHaveBeenCalledTimes(2);
  });

  it("a mesma resposta da Sofia reenviada (turno repetido) não sai duas vezes", async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY ??= "chave-de-teste";
    const ctx = { shopId: "shop-a", userId: "u", threadId: "t-1" };
    const m = (id: string, role: string, text: string) => ({
      id,
      role,
      parts: [{ type: "text", text }],
    });
    const pedido = [m("ui-1", "user", "manda oi pro cliente")];
    const turno = [...pedido, m("a-1", "assistant", "Posso enviar?"), m("ui-2", "user", "sim")];
    const chave = (text: string) => {
      const c = { to: "5511900000000", text };
      const r = conferirAprovacaoEnvio(emitirAprovacaoEnvio(ctx, c, pedido), ctx, c, turno);
      if (!r.ok) throw new Error(r.motivo);
      return r.externalId;
    };
    const sofia = () =>
      sendText({ to: "5511900000000", text: "Oi!", shopId: "shop-a", externalId: chave("Oi!") });
    await expect(sofia()).resolves.toEqual({ id: "recibo-1", status: "sent" });
    state.evolution.mockResolvedValue({ sent: true, externalId: "recibo-2" });
    await expect(sofia()).resolves.toEqual({ id: "recibo-1", status: "sent" });
    expect(state.evolution).toHaveBeenCalledOnce();
    // outra resposta aprovada no mesmo turno é outro envio
    await sendText({
      to: "5511900000000",
      text: "Outra coisa",
      shopId: "shop-a",
      externalId: chave("Outra coisa"),
    });
    expect(state.evolution).toHaveBeenCalledTimes(2);
  });

  it("com a trava, a Evolution nunca repete o POST na mesma chamada (retries 0)", async () => {
    await sendText(envio()); // sem deliveryRetries (como a Sofia e a avaliação)
    expect(state.evolution).toHaveBeenCalledWith("shop-a", expect.any(String), expect.any(String), {
      retries: 0,
    });
  });

  it("sem externalId, o envio segue sem trava (como antes)", async () => {
    await sendText(envio({ externalId: undefined }));
    await sendText(envio({ externalId: undefined }));
    expect(state.evolution).toHaveBeenCalledTimes(2);
    expect(state.sb!.chamadasRpc).toEqual([]);
  });
});
