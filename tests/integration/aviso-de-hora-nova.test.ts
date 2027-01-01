/**
 * A equipe mudou a hora (1.268): o cliente recebe a hora nova, por um canal só, e nada quando a hora já mudou de novo. A ordem
 * dos canais, a entrega incerta e as falhas de leitura são as mesmas do atraso (aviso-de-atraso.test.ts). O banco se prova em
 * tests/sql/hora-nova-ao-remarcar.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Evento = {
  event_id: string;
  tenant_id: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
};
const cena = vi.hoisted(() => ({
  handlers: new Map<string, (e: Evento) => Promise<void>>(),
  hora: null as Record<string, unknown> | null,
  leituraFalha: false,
  pedidos: [] as Record<string, unknown>[],
  modos: { whatsapp: "padrao", push: "padrao", email: "padrao" },
  whatsapp: vi.fn(),
  push: vi.fn(),
  email: vi.fn(),
}));

vi.mock("@/lib/realtime/outbox-consumer.server", () => ({
  registerChannelHandler: (canal: string, h: (e: Evento) => Promise<void>) =>
    cena.handlers.set(canal, h),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      switch (nome) {
        case "brizu_aviso_da_hora_nova":
          cena.pedidos.push(args);
          if (cena.leituraFalha) return { data: null, error: { message: "fora do ar" } };
          return { data: cena.hora, error: null };
        case "brizu_aviso_do_atendimento":
          return {
            data: {
              usuario_id: "conta-ana",
              email_destino: "ana@teste.invalid",
              nome: "Ana",
              modos: cena.modos,
            },
            error: null,
          };
        case "brizu_reservar_avisos":
          return { data: ["conta-ana"], error: null };
        case "brizu_anotar_avisos":
          return { data: null, error: null };
        default:
          throw new Error(`rotina inesperada: ${nome}`);
      }
    },
  },
}));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({ sendText: cena.whatsapp }));
vi.mock("@/lib/infra/push.server", () => ({ sendPushToUser: cena.push }));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: cena.email }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import "@/lib/realtime/channel-handlers.server";

const DE = "2099-01-15T17:00:00+00:00";
const PARA = "2099-01-16T18:30:00+00:00";
const entregar = (payload: Record<string, unknown> = { de: DE, para: PARA }) =>
  cena.handlers.get("hora_nova")!({
    event_id: "evento-1",
    tenant_id: "loja-1",
    aggregate_id: "atendimento-1",
    payload,
  });
const saiuPor = () => [cena.whatsapp, cena.push, cena.email].map((f) => f.mock.calls.length);

beforeEach(() => {
  vi.clearAllMocks();
  cena.hora = {
    telefone: "11955553529",
    cliente: "Ana",
    profissional: "Bia",
    estabelecimento: "Estúdio Sol",
    fuso: "America/Sao_Paulo",
  };
  cena.leituraFalha = false;
  cena.pedidos = [];
  cena.modos = { whatsapp: "padrao", push: "padrao", email: "padrao" };
  cena.whatsapp.mockResolvedValue({ status: "sent" });
  cena.push.mockResolvedValue({ configured: true, subscriptions: 1, sent: 1 });
  cena.email.mockResolvedValue({ ok: true });
});

describe("a hora nova dada pela equipe", () => {
  it("sai pelo WhatsApp com o dia e a hora de antes e os novos, no relógio do estabelecimento, e para ali", async () => {
    await entregar();
    expect(saiuPor()).toEqual([1, 0, 0]);
    expect(cena.pedidos[0]).toEqual({ _appointment_id: "atendimento-1", _para: PARA });
    expect(cena.whatsapp.mock.calls[0]![0]).toMatchObject({
      to: "5511955553529",
      shopId: "loja-1",
      externalId: "evento-1",
      text: "Oi, Ana! Seu horário em Estúdio Sol mudou: era quinta-feira, 15/01 às 14:00, e agora é sexta-feira, 16/01 às 15:30, com Bia. Se não puder, responda esta mensagem.",
    });
  });

  it("um aviso anterior estava a caminho: a mensagem diz só a hora nova", async () => {
    await entregar({ de: null, para: PARA });
    expect(cena.whatsapp.mock.calls[0]![0].text).toContain(
      "Seu horário em Estúdio Sol mudou: agora é sexta-feira, 16/01 às 15:30, com Bia.",
    );
  });

  it("sem WhatsApp, o aparelho leva a hora nova, e a tela bloqueada não mostra quem atende", async () => {
    cena.hora = { ...cena.hora, telefone: null };
    await entregar();
    expect(saiuPor()).toEqual([0, 1, 0]);
    expect(cena.push.mock.calls[0]![1]).toMatchObject({
      title: "Seu horário mudou",
      body: "Agora é sexta-feira, 16/01 às 15:30, em Estúdio Sol",
    });
  });

  it("sem WhatsApp nem aparelho, o e-mail leva a hora nova e não pede resposta", async () => {
    cena.modos = { whatsapp: "nunca", push: "nunca", email: "padrao" };
    await entregar();
    expect(saiuPor()).toEqual([0, 0, 1]);
    const { text } = cena.email.mock.calls[0]![0] as { text: string };
    expect(text).toContain(
      "e agora é sexta-feira, 16/01 às 15:30, com Bia. Se não puder, fale com o",
    );
    expect(text).not.toContain("responda esta mensagem");
  });

  it("a hora mudou de novo, o horário caiu ou começou: este aviso se cala", async () => {
    cena.hora = null;
    await entregar();
    expect(saiuPor()).toEqual([0, 0, 0]);
  });

  it("sem ler o horário nada sai, e a fila tenta de novo", async () => {
    cena.leituraFalha = true;
    await expect(entregar()).rejects.toThrow("hora_nova_read_failed");
    expect(saiuPor()).toEqual([0, 0, 0]);
  });

  it.each([[{ para: PARA }], [{ de: DE }]])(
    "linha da fila incompleta é recusada: %j",
    async (p) => {
      await expect(entregar(p)).rejects.toThrow("hora_nova_payload_invalid");
      expect(cena.pedidos).toEqual([]);
    },
  );
});
