import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Canal google_contacts da fila (src/lib/realtime/channel-handlers.server.ts)
 * por comportamento (correção 11): o processador registrado é pego do registro
 * e executado com a sincronização simulada. Confere-se que o canal existe, que
 * o evento CLIENT_UPSERTED é um tipo conhecido, que um pedido incoerente vai
 * para falha e que só uma sincronização de verdade (criado/atualizado) puxa o
 * próximo lote de clientes antigos.
 */
type Handler = (event: Record<string, unknown>) => Promise<void>;
const m = vi.hoisted(() => ({
  handlers: new Map<string, (event: Record<string, unknown>) => Promise<void>>(),
  sincronizar: vi.fn(),
  enfileirar: vi.fn(),
  logEvent: vi.fn(),
}));

vi.mock("@/lib/realtime/outbox-consumer.server", () => ({
  registerChannelHandler: (canal: string, h: Handler) => m.handlers.set(canal, h),
}));
vi.mock("@/lib/realtime/observability.server", () => ({
  logEvent: m.logEvent,
  logError: vi.fn(),
  metricCounter: vi.fn(),
  METRICS: {},
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/clientes/google-contatos.server", () => ({
  sincronizarClienteNoGoogle: m.sincronizar,
}));
vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  enfileirarContatosDaLoja: m.enfileirar,
}));

import "@/lib/realtime/channel-handlers.server";
import { EVENT_TYPES, OUTBOX_CHANNELS } from "@/lib/realtime/event-types";

const evento = (payload: unknown, aggregate = "c1"): Record<string, unknown> => ({
  event_id: "ev-1",
  aggregate_id: aggregate,
  tenant_id: "loja-1",
  payload,
});
const canal = () => m.handlers.get("google_contacts")!;

beforeEach(() => {
  m.sincronizar.mockReset().mockResolvedValue("criado");
  m.enfileirar.mockReset().mockResolvedValue(undefined);
  m.logEvent.mockReset();
});

describe("canal google_contacts", () => {
  it("está registrado, e o canal e o evento CLIENT_UPSERTED são tipos conhecidos", () => {
    expect(m.handlers.has("google_contacts")).toBe(true);
    expect(OUTBOX_CHANNELS).toContain("google_contacts");
    expect(EVENT_TYPES).toContain("CLIENT_UPSERTED");
  });

  it("sincroniza o cliente com a loja DO EVENTO e puxa o próximo lote do profissional", async () => {
    await canal()(evento({ client_id: "c1", professional_id: "p1" }));
    expect(m.sincronizar).toHaveBeenCalledWith("c1", "p1", "loja-1");
    expect(m.enfileirar).toHaveBeenCalledWith("p1");
  });

  it("sincronização atualizado: também puxa o próximo lote", async () => {
    m.sincronizar.mockResolvedValue("atualizado");
    await canal()(evento({ client_id: "c1", professional_id: "p1" }));
    expect(m.enfileirar).toHaveBeenCalledWith("p1");
  });

  it.each(["ignorado", "sem_conexao", "arquivado"])(
    "sincronização %s: não puxa o próximo lote",
    async (resultado) => {
      m.sincronizar.mockResolvedValue(resultado);
      await canal()(evento({ client_id: "c1", professional_id: "p1" }));
      expect(m.enfileirar).not.toHaveBeenCalled();
    },
  );

  it("próximo lote falhando não desfaz o contato salvo (o evento é entregue)", async () => {
    m.enfileirar.mockRejectedValue(new Error("fila fora"));
    await expect(
      canal()(evento({ client_id: "c1", professional_id: "p1" })),
    ).resolves.toBeUndefined();
  });

  it.each([
    [null],
    ["texto"],
    [{}],
    [{ client_id: "c1" }],
    [{ professional_id: "p1" }],
    [{ client_id: "", professional_id: "p1" }],
    [{ client_id: "c-outro", professional_id: "p1" }], // cliente diferente do agregado
  ])("pedido incoerente (%j): vai para a lista de falhas, sem sincronizar", async (payload) => {
    await expect(canal()(evento(payload))).rejects.toThrow("google_contacts_payload_invalido");
    expect(m.sincronizar).not.toHaveBeenCalled();
  });
});
