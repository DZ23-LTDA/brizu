/**
 * Cascata dos lembretes (R62, F4): um canal por lembrete na ordem WhatsApp → aviso → e-mail, respeitando a
 * escolha de quem recebe; entrega incerta não cai para outro canal; cancelado ou remarcado no meio não sai;
 * cada canal com a sua reserva; e-mail com recusa definitiva solta a reserva. O relógio entra como parâmetro.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  push: vi.fn(),
  email: vi.fn(),
  avisos: [] as unknown[],
  link: "a".repeat(64) as string | null,
  erroDoAviso: false,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendTextForShop: vi.fn() }));
vi.mock("@/lib/infra/push.server", () => ({
  sendPushToUser: (...a: unknown[]) => estado.push(...a),
}));
vi.mock("@/lib/avisos/email-de-lembrete.server", () => ({
  enviarEmailDeLembrete: (...a: unknown[]) => estado.email(...a),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

const { entregarLembrete } = await import("@/lib/avisos/cascata-do-lembrete.server");
const { NadaSaiuError, OutboxDeliveryUncertainError } =
  await import("@/lib/realtime/delivery-uncertain.server");

const INICIO = "2026-12-30T17:00:00.000Z";
const AGORA = new Date("2026-12-29T17:00:00Z");
const CHAVE = "barber-appointment-delivery:v1:loja:ag:reminder_24h";

type Modos = { whatsapp: string; push: string; email: string };
const PADRAO: Modos = { whatsapp: "padrao", push: "padrao", email: "padrao" };
const aviso = (modos: Partial<Modos> = {}, extra: Record<string, unknown> = {}) => ({
  usuario_id: "u1",
  email_destino: "maria@exemplo.com",
  nome: "Maria",
  modos: { ...PADRAO, ...modos },
  ...extra,
});

function montar(avisos: unknown[] = [aviso()]) {
  estado.avisos = [...avisos];
  estado.sb = makeSupabaseMock(
    {
      appointments: [
        {
          id: "ag",
          shop_id: "loja",
          status: "confirmed",
          starts_at: INICIO,
          reminder_24h_sent_at: null,
        },
      ],
      idempotency_keys: [],
    },
    {
      gravar: true,
      unicas: { idempotency_keys: ["key"] },
      rpc: {
        brizu_aviso_do_atendimento: () =>
          estado.erroDoAviso
            ? { data: null, error: { message: "x" } }
            : {
                data: estado.avisos.length > 1 ? estado.avisos.shift() : estado.avisos[0],
                error: null,
              },
        brizu_link_de_saida_do_atendimento: () => ({ data: estado.link, error: null }),
      },
    },
  );
}
const reservas = () => estado.sb!.tabelas.idempotency_keys!;
const agendamento = () => estado.sb!.tabelas.appointments![0]!;

const whatsappQue = (resultado: string) =>
  vi.fn(
    async (podeEnviar: () => Promise<boolean>) =>
      ((await podeEnviar()) ? resultado : "skipped") as never,
  );
const entregar = (
  whatsapp: ReturnType<typeof whatsappQue> | null = whatsappQue("sent"),
  fuso = "America/Sao_Paulo",
) =>
  entregarLembrete({
    appointmentId: "ag",
    shopId: "loja",
    kind: "reminder_24h",
    inicio: INICIO,
    agora: AGORA,
    whatsapp,
    dados: {
      estabelecimento: "Estúdio Lua",
      servico: "Corte",
      profissional: "Ana",
      fuso,
      endereco: null,
      telefone: null,
    },
  });

beforeEach(() => {
  estado.erroDoAviso = false;
  estado.link = "a".repeat(64);
  estado.push
    .mockReset()
    .mockResolvedValue({ configured: true, subscriptions: 1, sent: 1, failed: 0 });
  estado.email.mockReset().mockResolvedValue({ ok: true, id: "e1" });
  montar();
});

describe("ordem e preferências", () => {
  it("padrão com WhatsApp entregue: só ele", async () => {
    await expect(entregar()).resolves.toBe("sent");
    expect(estado.push).not.toHaveBeenCalled();
    expect(estado.email).not.toHaveBeenCalled();
  });

  it("WhatsApp não entrega: vai o aviso no aparelho (sem o serviço) e o lembrete é marcado; e-mail não", async () => {
    await expect(entregar(whatsappQue("skipped"))).resolves.toBe("sent");
    expect(estado.push).toHaveBeenCalledWith("u1", {
      title: "Lembrete do seu horário",
      body: "Amanhã às 14:00 em Estúdio Lua",
      url: "/app",
      tag: "lembrete-ag",
    });
    expect(estado.email).not.toHaveBeenCalled();
    expect(agendamento().reminder_24h_sent_at).toBeTruthy();
    expect(reservas().map((r) => r.key)).toEqual([`${CHAVE}:push`]);
  });

  it("loja de Manaus: o aviso no aparelho traz a hora de lá e diz qual relógio", async () => {
    await entregar(whatsappQue("skipped"), "America/Manaus");
    expect(estado.push).toHaveBeenCalledWith(
      "u1",
      expect.objectContaining({ body: "Amanhã às 13:00 (horário de Manaus) em Estúdio Lua" }),
    );
  });

  it("sem inscrição de aviso: o e-mail vai, e a reserva do aviso é solta", async () => {
    estado.push.mockResolvedValue({ configured: true, subscriptions: 0, sent: 0, failed: 0 });
    await expect(entregar(null)).resolves.toBe("sent");
    expect(estado.email).toHaveBeenCalledWith(
      expect.objectContaining({
        para: "maria@exemplo.com",
        nome: "Maria",
        temConta: true,
        appointmentId: "ag",
      }),
    );
    expect(reservas().map((r) => r.key)).toEqual([`${CHAVE}:email`]);
  });

  it("'sempre' soma o canal mesmo com o WhatsApp entregue", async () => {
    montar([aviso({ push: "sempre", email: "sempre" })]);
    await entregar();
    expect(estado.push).toHaveBeenCalledTimes(1);
    expect(estado.email).toHaveBeenCalledTimes(1);
  });

  it("WhatsApp 'nunca': nem chama o WhatsApp; vai o próximo", async () => {
    montar([aviso({ whatsapp: "nunca" })]);
    const zap = whatsappQue("sent");
    await entregar(zap);
    expect(zap).not.toHaveBeenCalled();
    expect(estado.push).toHaveBeenCalledTimes(1);
  });

  it("os três 'nunca': nada sai e nada é marcado", async () => {
    montar([aviso({ whatsapp: "nunca", push: "nunca", email: "nunca" })]);
    await expect(entregar()).resolves.toBe("skipped");
    expect(estado.push).not.toHaveBeenCalled();
    expect(estado.email).not.toHaveBeenCalled();
    expect(agendamento().reminder_24h_sent_at).toBeNull();
  });

  it("convidado sem conta: sem aviso no aparelho, o e-mail informado vai (link do horário)", async () => {
    montar([aviso({}, { usuario_id: null, nome: null })]);
    await entregar(null);
    expect(estado.push).not.toHaveBeenCalled();
    expect(estado.email).toHaveBeenCalledWith(
      expect.objectContaining({ temConta: false, nome: null }),
    );
  });

  it("sem ninguém para receber (ficha anonimizada): nada", async () => {
    montar([null]);
    const zap = whatsappQue("sent");
    await expect(entregar(zap)).resolves.toBe("skipped");
    expect(zap).not.toHaveBeenCalled();
  });

  it("não deu para ler a escolha: lança e nada sai", async () => {
    estado.erroDoAviso = true;
    const zap = whatsappQue("sent");
    await expect(entregar(zap)).rejects.toThrow("reminder_preference_read_failed");
    expect(zap).not.toHaveBeenCalled();
  });
});

describe("incerteza, mudança no meio e repetição", () => {
  it("WhatsApp incerto não cai para outro canal", async () => {
    await expect(entregar(whatsappQue("recovery_required"))).resolves.toBe("recovery_required");
    expect(estado.push).not.toHaveBeenCalled();
    expect(estado.email).not.toHaveBeenCalled();
  });

  it("remarcado durante o envio: nada mais sai com o horário antigo", async () => {
    const zap = vi.fn(async (podeEnviar: () => Promise<boolean>) => {
      agendamento().starts_at = "2026-12-31T17:00:00.000Z";
      expect(await podeEnviar()).toBe(false);
      return "skipped" as never;
    });
    await entregar(zap);
    expect(estado.push).not.toHaveBeenCalled();
    expect(estado.email).not.toHaveBeenCalled();
  });

  it("cancelado antes de começar: nada", async () => {
    agendamento().status = "canceled";
    const zap = whatsappQue("sent");
    await expect(entregar(zap)).resolves.toBe("skipped");
    expect(zap).not.toHaveBeenCalled();
  });

  it("saiu do e-mail entre um envio e outro: a releitura vale", async () => {
    estado.push.mockResolvedValue({ configured: true, subscriptions: 0, sent: 0, failed: 0 });
    montar([aviso(), aviso(), aviso({ email: "nunca" })]);
    await entregar(null);
    expect(estado.email).not.toHaveBeenCalled();
  });

  it("segunda execução: a reserva do canal impede duplicar", async () => {
    await entregar(whatsappQue("skipped"));
    await expect(entregar(whatsappQue("skipped"))).resolves.toBe("replayed");
    expect(estado.push).toHaveBeenCalledTimes(1);
  });

  it("outra execução cuidando deste lembrete: nada sai; trava vencida é tomada", async () => {
    const trava = {
      key: `${CHAVE}:trava`,
      scope: "barber_appointment_delivery_v1",
      response_status: 202,
    };
    reservas().push({ ...trava, expires_at: new Date(Date.now() + 60_000).toISOString() });
    const zap = whatsappQue("sent");
    await expect(entregar(zap)).resolves.toBe("skipped");
    expect(zap).not.toHaveBeenCalled();
    reservas()[0]!.expires_at = new Date(Date.now() - 1_000).toISOString();
    await expect(entregar(zap)).resolves.toBe("sent");
    expect(reservas().map((r) => r.key)).not.toContain(`${CHAVE}:trava`);
  });

  it("aviso já entregue numa execução anterior: o WhatsApp padrão não sai depois", async () => {
    await entregar(whatsappQue("skipped"));
    agendamento().reminder_24h_sent_at = null;
    const zap = whatsappQue("sent");
    await expect(entregar(zap)).resolves.toBe("replayed");
    expect(zap).not.toHaveBeenCalled();
  });

  it("e-mail já reservado numa execução anterior: o aviso padrão não sai depois", async () => {
    estado.push.mockResolvedValue({ configured: true, subscriptions: 0, sent: 0, failed: 0 });
    await entregar(null);
    estado.push.mockClear();
    estado.push.mockResolvedValue({ configured: true, subscriptions: 1, sent: 1, failed: 0 });
    agendamento().reminder_24h_sent_at = null;
    await entregar(null);
    expect(estado.push).not.toHaveBeenCalled();
    expect(estado.email).toHaveBeenCalledTimes(1);
  });

  it("e-mail: erro do servidor do provedor é incerto (fica reservado); recusa solta a reserva", async () => {
    montar([aviso({}, { usuario_id: null })]);
    estado.email.mockResolvedValue({ ok: false, error: "x", status: 500 });
    await expect(entregar(null)).resolves.toBe("recovery_required");
    expect(reservas()).toHaveLength(1);
    montar([aviso({}, { usuario_id: null })]);
    estado.email.mockResolvedValue({ ok: false, error: "x", status: 422 });
    await expect(entregar(null)).resolves.toBe("skipped");
    expect(reservas()).toHaveLength(0);
    montar([aviso({}, { usuario_id: null })]);
    estado.email.mockResolvedValue({ ok: false, semEnvio: true });
    await expect(entregar(null)).resolves.toBe("nao_saiu");
    expect(reservas()).toHaveLength(0);
  });

  it("falha nossa (e-mail sem configuração, chave recusada, aparelhos não lidos) não é 'pulado'", async () => {
    montar([aviso({}, { usuario_id: null })]);
    estado.email.mockResolvedValue({ ok: false, error: "x", status: 401 });
    await expect(entregar(null)).resolves.toBe("nao_saiu");
    montar([aviso({}, { email_destino: null })]);
    estado.push.mockRejectedValue(new NadaSaiuError("push_subscriptions_read_failed"));
    await expect(entregar(null)).resolves.toBe("nao_saiu");
  });

  it("WhatsApp que não saiu por falha nossa ainda tenta o canal seguinte", async () => {
    await expect(entregar(whatsappQue("nao_saiu"))).resolves.toBe("sent");
  });

  it("sem link de saída o e-mail não sai", async () => {
    montar([aviso({}, { usuario_id: null })]);
    estado.link = null;
    await expect(entregar(null)).resolves.toBe("skipped");
    expect(estado.email).not.toHaveBeenCalled();
    expect(reservas()).toHaveLength(0);
  });

  it("falha ao ler os aparelhos (nada saiu): solta a reserva do aviso e vai o e-mail", async () => {
    estado.push.mockRejectedValue(new NadaSaiuError("push_subscriptions_read_failed"));
    await expect(entregar(null)).resolves.toBe("sent");
    expect(estado.email).toHaveBeenCalledTimes(1);
    expect(reservas().map((r) => r.key)).toEqual([`${CHAVE}:email`]);
  });

  it("aviso no aparelho sem confirmação: incerto, e o e-mail não vai", async () => {
    estado.push.mockRejectedValue(
      new OutboxDeliveryUncertainError("push_delivery_partial_or_unknown"),
    );
    await expect(entregar(null)).resolves.toBe("recovery_required");
    expect(estado.email).not.toHaveBeenCalled();
  });
});
