/**
 * Consumidor de campanha do outbox (WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED):
 * preflight de consentimento, ritmo por loja, início com o claim do outbox,
 * envio único pelo hub e ack / fail / uncertain. As RPCs do banco são
 * simuladas pelo seu contrato (a prova SQL cobre o comportamento delas); aqui
 * se confere O QUE o consumidor chama, em que ordem, e o que nunca chama.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const st = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  sendText: vi.fn(),
  preflight: [] as unknown,
  inicio: [] as unknown,
  ritmo: [] as unknown,
  erros: {} as Record<string, string>,
  devolver: "devolvido",
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return st.sb;
  },
}));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({ sendText: st.sendText }));

import {
  entregarCampanha,
  CAMPANHA_ENVIOS_POR_MINUTO,
} from "@/lib/realtime/campanha-whatsapp.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import {
  OutboxAdiarEntregaError,
  OutboxEstacionarError,
} from "@/lib/realtime/adiar-entrega.server";

const ALVO = { shop_id: "shop-a", phone: "5511900000001", message: "Promo de dezembro" };
const evento = (extra: Record<string, unknown> = {}) => ({
  id: "outbox-1",
  tenant_id: "shop-a",
  aggregate_id: "recipient-1",
  claim_token: "claim-1",
  payload: {
    shop_id: "shop-a",
    campaign_id: "camp-1",
    recipient_id: "recipient-1",
    client_id: "cli-1",
  },
  ...extra,
});

const responde = (nome: string, valor: () => unknown) => (args: unknown) => {
  if (st.erros[nome]) return { data: null, error: { message: st.erros[nome] } };
  void args;
  return valor();
};

beforeEach(() => {
  vi.clearAllMocks();
  st.erros = {};
  st.devolver = "devolvido";
  st.preflight = [ALVO];
  st.inicio = [ALVO];
  st.ritmo = [{ allowed: true, current_count: 1, retry_after: 59 }];
  st.sendText.mockResolvedValue({ id: "wamid.1", status: "sent" });
  st.sb = makeSupabaseMock(
    {
      whatsapp_campaign_recipients: [{ id: "recipient-1", shop_id: "shop-a", client_id: "cli-1" }],
    },
    {
      gravar: true,
      rpc: {
        dz23_begin_whatsapp_campaign_delivery: (a: unknown) => {
          const { _preflight_only } = a as { _preflight_only: boolean };
          return _preflight_only
            ? responde("preflight", () => st.preflight)(a)
            : responde("inicio", () => st.inicio)(a);
        },
        rate_limit_check: responde("ritmo", () => st.ritmo),
        dz23_ack_whatsapp_campaign_delivery: responde("ack", () => true),
        dz23_fail_whatsapp_campaign_delivery: responde("fail", () => true),
        dz23_mark_whatsapp_campaign_delivery_uncertain: responde("incerto", () => true),
        brizu_campanha_devolver_a_fila: responde("devolver", () => st.devolver),
      },
    },
  );
});
const chamadas = () => st.sb!.chamadasRpc.map((c) => c.nome);

describe("entrega de campanha pelo outbox", () => {
  it("caminho feliz: preflight, ritmo, início, um envio pela trava do hub e ack", async () => {
    await expect(entregarCampanha(evento())).resolves.toBeUndefined();
    expect(chamadas()).toEqual([
      "dz23_begin_whatsapp_campaign_delivery",
      "rate_limit_check",
      "dz23_begin_whatsapp_campaign_delivery",
      "dz23_ack_whatsapp_campaign_delivery",
    ]);
    const [pre, ritmo, inicio, ack] = st.sb!.chamadasRpc.map((c) => c.args);
    expect(pre).toMatchObject({
      _recipient_id: "recipient-1",
      _outbox_event_id: "outbox-1",
      _claim_token: "claim-1",
      _preflight_only: true,
    });
    expect(ritmo).toEqual({
      _key: "whatsapp-campanha:shop-a",
      _limit: CAMPANHA_ENVIOS_POR_MINUTO,
      _window_seconds: 60,
    });
    expect(inicio).toMatchObject({ _claim_token: "claim-1", _preflight_only: false });
    expect(st.sendText).toHaveBeenCalledExactlyOnceWith({
      shopId: "shop-a",
      to: "5511900000001",
      text: "Promo de dezembro",
      externalId: "campaign-recipient:recipient-1",
      deliveryRetries: 0,
      // a oferta é conferida de novo no envio, pelo cliente da linha (F27-10)
      finalidade: { tipo: "marketing", clienteId: "cli-1" },
    });
    expect(ack).toEqual({
      _recipient_id: "recipient-1",
      _outbox_event_id: "outbox-1",
      _external_id: "wamid.1",
    });
  });

  it("sem o cliente na linha da campanha: o destinatário falha e nada sai (falha fechada)", async () => {
    st.sb!.tabelas.whatsapp_campaign_recipients![0]!.client_id = null;
    await entregarCampanha(evento());
    expect(st.sendText).not.toHaveBeenCalled();
    const falha = st.sb!.chamadasRpc.find((c) => c.nome === "dz23_fail_whatsapp_campaign_delivery");
    expect(falha?.args).toMatchObject({ _reason: "campaign_client_missing" });
  });

  it("o portão do hub recusa no envio (revogou agora): nada sai e volta para a fila, sem falhar", async () => {
    st.sendText.mockRejectedValue(new Error("envio_bloqueado"));
    const erro = await entregarCampanha(evento()).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(OutboxAdiarEntregaError);
    expect(chamadas()).toContain("brizu_campanha_devolver_a_fila");
    expect(chamadas()).not.toContain("dz23_fail_whatsapp_campaign_delivery");
  });

  it("consentimento revogado antes do envio (preflight vazio): nada sai, nem conta no ritmo", async () => {
    st.preflight = [];
    await entregarCampanha(evento());
    expect(chamadas()).toEqual(["dz23_begin_whatsapp_campaign_delivery"]);
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("revogado ENTRE o preflight e o início (início vazio): nada sai", async () => {
    st.inicio = [];
    await entregarCampanha(evento());
    expect(st.sendText).not.toHaveBeenCalled();
    expect(chamadas()).not.toContain("dz23_ack_whatsapp_campaign_delivery");
  });

  it("acima do ritmo da loja: estaciona antes do início, sem enviar", async () => {
    st.ritmo = [{ allowed: false, current_count: 21, retry_after: 30 }];
    const erro = await entregarCampanha(evento()).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(OutboxEstacionarError);
    expect((erro as OutboxEstacionarError).atrasoMinimoMs).toBe(30_000);
    expect(chamadas()).toEqual(["dz23_begin_whatsapp_campaign_delivery", "rate_limit_check"]);
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("desfecho incerto: marca para a reconciliação e mantém incerto (sem reenvio)", async () => {
    st.sendText.mockRejectedValue(new OutboxDeliveryUncertainError("whatsapp_envio_em_andamento"));
    await expect(entregarCampanha(evento())).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(chamadas()).toContain("dz23_mark_whatsapp_campaign_delivery_uncertain");
    expect(chamadas()).not.toContain("dz23_fail_whatsapp_campaign_delivery");
    expect(chamadas()).not.toContain("dz23_ack_whatsapp_campaign_delivery");
  });

  it("nada saiu (recusa, limite, trava indisponível): devolve à fila e adia, sem fail", async () => {
    st.sendText.mockRejectedValue(new Error("whatsapp_meta_limite"));
    const erro = await entregarCampanha(evento()).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(OutboxAdiarEntregaError);
    const volta = st.sb!.chamadasRpc.find((c) => c.nome === "brizu_campanha_devolver_a_fila");
    expect(volta?.args).toEqual({
      _recipient_id: "recipient-1",
      _outbox_event_id: "outbox-1",
      _motivo: "whatsapp_meta_limite",
    });
    expect(chamadas()).not.toContain("dz23_fail_whatsapp_campaign_delivery");
  });

  it("nada saiu no teto de tentativas: o banco falha o destinatário e o evento se resolve", async () => {
    st.devolver = "falhou";
    st.sendText.mockRejectedValue(new Error("whatsapp_evolution_delivery_failed"));
    await expect(entregarCampanha(evento())).resolves.toBeUndefined();
  });

  it("ack com queda passageira: segunda tentativa grava o recibo", async () => {
    let vez = 0;
    st.sb!.chamadasRpc.length = 0;
    st.erros = {};
    const original = st.sb!.rpc.bind(st.sb);
    st.sb!.rpc = ((nome: string, args: unknown) => {
      if (nome === "dz23_ack_whatsapp_campaign_delivery" && vez++ === 0) {
        return Promise.resolve({ data: null, error: { message: "queda" } });
      }
      return original(nome as never, args as never);
    }) as NonNullable<typeof st.sb>["rpc"];
    await expect(entregarCampanha(evento())).resolves.toBeUndefined();
    expect(vez).toBe(2);
    expect(st.sendText).toHaveBeenCalledOnce();
  });

  it("enviado mas sem gravar o recibo (ack falhou): incerto, nunca reenvio", async () => {
    st.erros.ack = "rede";
    await expect(entregarCampanha(evento())).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(st.sendText).toHaveBeenCalledOnce();
  });

  it("evento de outra loja ou sem claim: recusa antes de qualquer RPC", async () => {
    await expect(
      entregarCampanha(evento({ payload: { shop_id: "shop-b", recipient_id: "recipient-1" } })),
    ).rejects.toThrow("outbox_shop_scope_mismatch");
    await expect(
      entregarCampanha(evento({ payload: { shop_id: "shop-a", recipient_id: "outro" } })),
    ).rejects.toThrow("outbox_shop_scope_mismatch");
    await expect(entregarCampanha(evento({ claim_token: null }))).rejects.toThrow(
      "campaign_claim_token_missing",
    );
    expect(chamadas()).toEqual([]);
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("erro no início da entrega: devolve à fila (o início pode ter sido gravado) e relança", async () => {
    st.erros = { inicio: "rede" };
    await expect(entregarCampanha(evento())).rejects.toThrow("campaign_begin_failed");
    expect(chamadas()).toContain("brizu_campanha_devolver_a_fila");
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("incerto que não grava na 1ª vez: tenta de novo; sem gravar, segue incerto", async () => {
    st.sendText.mockRejectedValue(new OutboxDeliveryUncertainError("whatsapp_envio_em_andamento"));
    st.erros = { incerto: "rede" };
    await expect(entregarCampanha(evento())).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    const marcas = chamadas().filter((n) => n === "dz23_mark_whatsapp_campaign_delivery_uncertain");
    expect(marcas).toHaveLength(2);
    expect(chamadas()).not.toContain("brizu_campanha_devolver_a_fila");
  });

  it("erro no início E na devolução: incerto (fica para a reconciliação), nada sai", async () => {
    st.erros = { inicio: "rede", devolver: "rede" };
    await expect(entregarCampanha(evento())).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("falha nas consultas antes do envio: erro comum (retentativa), nada sai", async () => {
    for (const rpc of ["preflight", "ritmo", "inicio"]) {
      st.erros = { [rpc]: "rede" };
      await expect(entregarCampanha(evento())).rejects.toThrow(/campaign_/);
    }
    expect(st.sendText).not.toHaveBeenCalled();
  });
});
