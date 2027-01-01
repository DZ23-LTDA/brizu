/**
 * O aviso do atraso do profissional (1.266): um por cliente, com a hora certa, por um canal só, e calado quando a hora já
 * mudou de novo. O banco (quem é avisado, qual hora vale) se prova em tests/sql/estou-atrasado.sql.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

type Evento = {
  event_id: string;
  tenant_id: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
};
const cena = vi.hoisted(() => ({
  handlers: new Map<string, (e: Evento) => Promise<void>>(),
  /** uma resposta por leitura; a última se repete */
  atrasos: [] as unknown[],
  aviso: {} as Record<string, unknown> | null,
  leituraFalha: false,
  anotacoesQueFalham: 0,
  reservadas: ["conta-ana"] as string[],
  anotado: [] as Record<string, unknown>[],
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
        case "brizu_aviso_do_atraso":
          if (cena.leituraFalha) return { data: null, error: { message: "fora do ar" } };
          return {
            data: cena.atrasos.length > 1 ? cena.atrasos.shift() : cena.atrasos[0],
            error: null,
          };
        case "brizu_aviso_do_atendimento":
          return { data: cena.aviso, error: null };
        case "brizu_reservar_avisos":
          return { data: cena.reservadas, error: null };
        case "brizu_anotar_avisos":
          return { data: null, error: null };
        case "brizu_anotar_aviso_do_atraso":
          cena.anotado.push(args);
          return {
            data: null,
            error:
              cena.anotado.length <= cena.anotacoesQueFalham ? { message: "fora do ar" } : null,
          };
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

const PARA = "2099-01-10T17:15:00+00:00";
const HORARIOS = [{ id: "atendimento-1", para: PARA }];
const ATRASO = {
  atendimento: "atendimento-1",
  horarios: [{ id: "atendimento-1", de: "2099-01-10T17:00:00+00:00", para: PARA }],
  telefone: "11955553527",
  cliente: "Ana",
  profissional: "Bia",
  estabelecimento: "Estúdio Sol",
  fuso: "America/Sao_Paulo",
};
const evento: Evento = {
  event_id: "evento-1",
  tenant_id: "loja-1",
  aggregate_id: "atendimento-1",
  payload: { horarios: HORARIOS },
};
const entregar = (e: Evento = evento) => cena.handlers.get("atraso")!(e);
const saiuPor = () => ({
  whatsapp: cena.whatsapp.mock.calls.length,
  push: cena.push.mock.calls.length,
  email: cena.email.mock.calls.length,
});
const modos = (whatsapp: string, push: string, email: string) => ({
  usuario_id: "conta-ana",
  email_destino: "ana@teste.invalid",
  nome: "Ana",
  modos: { whatsapp, push, email },
});

beforeEach(() => {
  vi.clearAllMocks();
  cena.atrasos = [ATRASO];
  cena.aviso = modos("padrao", "padrao", "padrao");
  cena.leituraFalha = false;
  cena.anotacoesQueFalham = 0;
  cena.reservadas = ["conta-ana"];
  cena.anotado = [];
  cena.whatsapp.mockResolvedValue({ status: "sent" });
  cena.push.mockResolvedValue({ configured: true, subscriptions: 1, sent: 1 });
  cena.email.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("um aviso por cliente", () => {
  it("sai pelo WhatsApp com a hora de antes e a nova, no relógio do estabelecimento, e para ali", async () => {
    await entregar();
    expect(saiuPor()).toEqual({ whatsapp: 1, push: 0, email: 0 });
    expect(cena.whatsapp.mock.calls[0]![0]).toMatchObject({
      to: "5511955553527",
      shopId: "loja-1",
      externalId: "evento-1",
    });
    const texto = cena.whatsapp.mock.calls[0]![0].text as string;
    expect(texto).toContain("Bia está com um pequeno atraso");
    expect(texto).toMatch(/passou das 14:00 para as 14:15/);
    expect(texto).toContain("Estúdio Sol");
    expect(texto).toContain("responda esta mensagem ou fale com o estabelecimento");
    // o dia do teste não é hoje
    expect(texto).not.toContain("de hoje");
    expect(cena.anotado).toEqual([{ _horarios: ATRASO.horarios, _aviso: "enviado" }]);
  });

  it("dois atendimentos da mesma pessoa: uma mensagem, com os dois horários", async () => {
    cena.atrasos = [
      {
        ...ATRASO,
        horarios: [
          ...ATRASO.horarios,
          {
            id: "atendimento-2",
            de: "2099-01-10T17:30:00+00:00",
            para: "2099-01-10T17:45:00+00:00",
          },
        ],
      },
    ];
    await entregar();
    expect(saiuPor()).toEqual({ whatsapp: 1, push: 0, email: 0 });
    expect(cena.whatsapp.mock.calls[0]![0].text).toMatch(
      /Os seus horários .*passaram das 14:00 para as 14:15 e das 14:30 para as 14:45\./,
    );
  });

  it("a hora mudou de novo ou o horário caiu: este aviso se cala, sem anotar nada", async () => {
    cena.atrasos = [null];
    await entregar();
    expect(saiuPor()).toEqual({ whatsapp: 0, push: 0, email: 0 });
    expect(cena.anotado).toEqual([]);
  });

  it("um dos horários da pessoa caiu antes do envio: só o que foi dito fica como avisado", async () => {
    await entregar({
      ...evento,
      payload: { horarios: [...HORARIOS, { id: "atendimento-2", para: PARA }] },
    });
    expect(cena.anotado).toEqual([{ _horarios: ATRASO.horarios, _aviso: "enviado" }]);
  });

  it("um horário caiu entre o canal incerto e o confirmado: vale o que o confirmado disse", async () => {
    const segundo = { id: "atendimento-2", de: ATRASO.horarios[0]!.para, para: PARA };
    cena.atrasos = [{ ...ATRASO, horarios: [...ATRASO.horarios, segundo] }, ATRASO];
    cena.aviso = modos("padrao", "sempre", "padrao");
    cena.whatsapp.mockRejectedValue(new OutboxDeliveryUncertainError("x"));
    await entregar();
    expect(saiuPor()).toEqual({ whatsapp: 1, push: 1, email: 0 });
    expect(cena.anotado).toEqual([{ _horarios: ATRASO.horarios, _aviso: "enviado" }]);
  });

  it("a hora mudou no meio da troca de canal: o canal seguinte não leva a hora velha", async () => {
    cena.atrasos = [ATRASO, null];
    cena.whatsapp.mockRejectedValue(new Error("recusado"));
    await entregar();
    expect(saiuPor()).toEqual({ whatsapp: 1, push: 0, email: 0 });
    expect(cena.anotado).toEqual([]);
  });

  it("cai para o aparelho e depois para o e-mail só quando nada saiu; o e-mail não pede resposta", async () => {
    cena.whatsapp.mockRejectedValue(new Error("recusado"));
    cena.push.mockResolvedValue({ configured: true, subscriptions: 0, sent: 0 });
    await entregar();
    expect(saiuPor()).toEqual({ whatsapp: 1, push: 1, email: 1 });
    expect(cena.push.mock.calls[0]![1]).toMatchObject({
      title: "Seu horário mudou",
      body: "Das 14:00 para as 14:15 em Estúdio Sol",
    });
    const email = cena.email.mock.calls[0]![0] as { text: string; to: string };
    expect(email.to).toBe("ana@teste.invalid");
    expect(email.text).not.toContain("responda esta mensagem");
    expect(cena.anotado[0]).toMatchObject({ _aviso: "enviado" });
  });

  it.each([
    [
      "WhatsApp",
      () => cena.whatsapp.mockRejectedValue(new OutboxDeliveryUncertainError("x")),
      { whatsapp: 1, push: 0, email: 0 },
    ],
    [
      "aparelho",
      () => {
        cena.whatsapp.mockRejectedValue(new Error("recusado"));
        cena.push.mockRejectedValue(new OutboxDeliveryUncertainError("x"));
      },
      { whatsapp: 1, push: 1, email: 0 },
    ],
    [
      "aparelho já reservado por uma tentativa anterior",
      () => {
        cena.whatsapp.mockRejectedValue(new Error("recusado"));
        cena.reservadas = [];
      },
      { whatsapp: 1, push: 0, email: 0 },
    ],
  ])("entrega incerta por %s não repete em outro canal", async (_nome, preparar, esperado) => {
    preparar();
    await entregar();
    expect(saiuPor()).toEqual(esperado);
    expect(cena.anotado[0]).toMatchObject({ _aviso: "incerto" });
  });
});

describe("a escolha de quem recebe", () => {
  it("'nunca' não recebe por aquele canal", async () => {
    cena.aviso = modos("nunca", "nunca", "padrao");
    await entregar();
    expect(saiuPor()).toEqual({ whatsapp: 0, push: 0, email: 1 });
  });

  it("'sempre' soma, como no lembrete", async () => {
    cena.aviso = modos("padrao", "sempre", "padrao");
    await entregar();
    expect(saiuPor()).toEqual({ whatsapp: 1, push: 1, email: 0 });
  });

  it("sem telefone, conta nem e-mail de verdade: fica anotado que ninguém foi avisado", async () => {
    cena.atrasos = [{ ...ATRASO, telefone: null }];
    cena.aviso = {
      ...modos("padrao", "padrao", "padrao"),
      usuario_id: null,
      email_destino: "x@dz23.local",
    };
    await entregar();
    expect(saiuPor()).toEqual({ whatsapp: 0, push: 0, email: 0 });
    expect(cena.anotado[0]).toMatchObject({ _aviso: "sem_canal" });
  });
});

describe("falhas", () => {
  it("sem ler o horário nada sai, e a fila tenta de novo", async () => {
    cena.leituraFalha = true;
    await expect(entregar()).rejects.toThrow("atraso_read_failed");
    expect(saiuPor()).toEqual({ whatsapp: 0, push: 0, email: 0 });
  });

  it("o banco cai depois de o WhatsApp entregar: anota o que saiu e a fila não repete", async () => {
    cena.aviso = modos("padrao", "sempre", "padrao");
    cena.whatsapp.mockImplementation(async () => {
      cena.leituraFalha = true;
      return { status: "sent" };
    });
    await expect(entregar()).resolves.toBeUndefined();
    expect(saiuPor()).toEqual({ whatsapp: 1, push: 0, email: 0 });
    expect(cena.anotado).toEqual([{ _horarios: ATRASO.horarios, _aviso: "enviado" }]);
  });

  it.each([
    ["uma vez: insiste e anota", 1, 2],
    ["sempre: desiste, e a fila não repete o aviso", 99, 3],
  ])("o aviso saiu e a anotação falhou %s", async (_nome, falhas, tentativas) => {
    vi.useFakeTimers();
    cena.anotacoesQueFalham = falhas;
    const entrega = entregar();
    await vi.runAllTimersAsync();
    await expect(entrega).resolves.toBeUndefined();
    expect(saiuPor().whatsapp).toBe(1);
    expect(cena.anotado).toHaveLength(tentativas);
  });

  it.each([
    ["sem horários", { horarios: [] }],
    ["de outro atendimento", { horarios: [{ id: "atendimento-2", para: PARA }] }],
  ])("linha da fila %s é recusada", async (_nome, payload) => {
    await expect(entregar({ ...evento, payload })).rejects.toThrow("atraso_payload_invalid");
    expect(saiuPor()).toEqual({ whatsapp: 0, push: 0, email: 0 });
  });
});
