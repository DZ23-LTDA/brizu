/**
 * Mídia da fila pelo hub (sendMedia) com a MESMA trava durável do texto
 * (migração 20261124001900): reserva antes do POST, replay devolve o recibo
 * gravado, envio em andamento ou incerto não reenvia, só a falha de antes do
 * POST libera a chave. E nunca há repetição do POST dentro da chamada. As RPCs
 * da trava são simuladas com as mesmas transições da migração.
 */
import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  provedor: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendMediaForShopNaFila: state.provedor }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { sendMedia } from "@/lib/atendimento/whatsapp-hub.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

type Envio = { chave: string; situacao: string; recibo: string | null; tentativa: number };
const envios: Envio[] = [];
const achar = (chave: string) => envios.find((e) => e.chave === chave);

const RPCS = {
  // o número ainda é da pessoa (3447)
  brizu_numero_recebe: () => true,
  brizu_whatsapp_reservar_envio: (a: unknown) => {
    const { _external_id } = a as { _external_id: string };
    const e = achar(_external_id);
    if (!e) {
      envios.push({ chave: _external_id, situacao: "reservado", recibo: null, tentativa: 1 });
      return [{ situacao: "reservado", provider_message_id: null, tentativa: 1 }];
    }
    if (e.situacao === "enviado") return [{ situacao: "enviado", provider_message_id: e.recibo }];
    if (e.situacao === "falhou") {
      e.situacao = "reservado";
      e.tentativa++;
      return [{ situacao: "reservado", provider_message_id: null, tentativa: e.tentativa }];
    }
    return [{ situacao: "em_andamento", provider_message_id: null }];
  },
  brizu_whatsapp_iniciar_envio: (a: unknown) => {
    const { _external_id, _tentativa } = a as { _external_id: string; _tentativa: number };
    const e = achar(_external_id);
    if (!e || e.situacao !== "reservado" || e.tentativa !== _tentativa) return false;
    e.situacao = "enviando";
    return true;
  },
  brizu_whatsapp_concluir_envio: (a: unknown) => {
    const { _external_id, _provider_message_id } = a as Record<string, string>;
    const e = achar(_external_id)!;
    e.situacao = "enviado";
    e.recibo = _provider_message_id;
    return true;
  },
  brizu_whatsapp_marcar_incerto: (a: unknown) => {
    const e = achar((a as { _external_id: string })._external_id);
    if (e && (e.situacao === "reservado" || e.situacao === "enviando")) e.situacao = "incerto";
    return true;
  },
  brizu_whatsapp_liberar_envio: (a: unknown) => {
    const e = achar((a as { _external_id: string })._external_id);
    if (e && (e.situacao === "reservado" || e.situacao === "enviando")) e.situacao = "falhou";
    return true;
  },
};

const PEDIDO = {
  to: "+5511999999999",
  shopId: "loja-1",
  externalId: "evento-1",
  url: "https://storage.invalid/assinada",
  finalidade: OPERACIONAL,
  midia: {
    kind: "image" as const,
    fileName: "foto.webp",
    mimetype: "image/webp",
    caption: "olha",
  },
};

beforeEach(() => {
  envios.length = 0;
  state.provedor.mockReset().mockResolvedValue({ sent: true, externalId: "wamid-1" });
  state.sb = makeSupabaseMock({}, { rpc: RPCS });
});

describe("sendMedia: a mídia nunca sai duas vezes", () => {
  it("envia uma vez, com a URL assinada, e grava o recibo na trava", async () => {
    await expect(sendMedia(PEDIDO)).resolves.toEqual({ id: "wamid-1", status: "sent" });
    expect(state.provedor).toHaveBeenCalledTimes(1);
    expect(state.provedor).toHaveBeenCalledWith("loja-1", "+5511999999999", {
      kind: "image",
      fileName: "foto.webp",
      mimetype: "image/webp",
      caption: "olha",
      media: "https://storage.invalid/assinada",
      finalidade: OPERACIONAL,
    });
    expect(achar("evento-1")).toMatchObject({ situacao: "enviado", recibo: "wamid-1" });
  });

  it("replay da mesma chave: devolve o recibo gravado, sem chamar o provedor", async () => {
    await sendMedia(PEDIDO);
    state.provedor.mockClear();
    await expect(sendMedia(PEDIDO)).resolves.toEqual({ id: "wamid-1", status: "sent" });
    expect(state.provedor).not.toHaveBeenCalled();
  });

  it("erro do provedor depois do POST (pode ter saído): incerto e NUNCA reenvia", async () => {
    state.provedor.mockResolvedValue({ sent: false, skipped: "send_error" });
    await expect(sendMedia(PEDIDO)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(achar("evento-1")).toMatchObject({ situacao: "incerto" });
    // nova tentativa do outbox: em andamento, nada sai
    state.provedor.mockClear();
    await expect(sendMedia(PEDIDO)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(state.provedor).not.toHaveBeenCalled();
  });

  it("sem recibo do provedor: incerto, não reenvia", async () => {
    state.provedor.mockResolvedValue({ sent: true, externalId: undefined });
    await expect(sendMedia(PEDIDO)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(achar("evento-1")).toMatchObject({ situacao: "incerto" });
  });

  it("exceção do adaptador: incerto (o POST pode ter saído)", async () => {
    state.provedor.mockRejectedValue(new Error("caiu"));
    await expect(sendMedia(PEDIDO)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(achar("evento-1")).toMatchObject({ situacao: "incerto" });
  });

  it("antes do POST (desconectado): nada saiu, a chave é liberada para nova tentativa", async () => {
    state.provedor.mockResolvedValue({ sent: false, skipped: "not_connected" });
    await expect(sendMedia(PEDIDO)).rejects.toThrow("whatsapp_evolution_delivery_failed");
    expect(achar("evento-1")).toMatchObject({ situacao: "falhou" });
    state.provedor.mockResolvedValue({ sent: true, externalId: "wamid-2" });
    await expect(sendMedia(PEDIDO)).resolves.toEqual({ id: "wamid-2", status: "sent" });
  });

  it("recusa certa do POST: libera a chave e diz o motivo; sem o motivo, é incerta", async () => {
    state.provedor.mockResolvedValue({
      sent: false,
      skipped: "envio_recusado",
      recusa: "arquivo",
    });
    await expect(sendMedia(PEDIDO)).rejects.toThrow("whatsapp_evolution_recusou:arquivo");
    expect(achar("evento-1")).toMatchObject({ situacao: "falhou" });
    state.provedor.mockResolvedValue({ sent: false, skipped: "envio_recusado" });
    await expect(sendMedia(PEDIDO)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(achar("evento-1")).toMatchObject({ situacao: "incerto" });
  });

  it("sem chave: recusa antes de qualquer envio (mídia nunca sai sem a trava)", async () => {
    await expect(sendMedia({ ...PEDIDO, externalId: " " })).rejects.toThrow(/obrigatórios/);
    expect(state.provedor).not.toHaveBeenCalled();
  });
});
