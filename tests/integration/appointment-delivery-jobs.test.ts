import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): appointments,
 * appointment_reminders e idempotency_keys (a reserva de cada envio) são
 * tabelas de verdade; a chave da reserva é única como no banco, então duas
 * execuções simultâneas disputam a mesma reserva. Falhas de banco são ligadas
 * por "tabela.operação" (lidas na hora de cada chamada).
 */
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  erros: {} as Record<string, { code: string; message: string }>,
  vazios: [] as string[],
  send: vi.fn(),
  rate: vi.fn(),
  // portão do envio (F27-10): o banco decide; aqui cada teste escolhe a resposta
  portao: vi.fn(),
  cabe: true,
}));
/** liga a falha de banco em "tabela.operação" (vazio = nenhuma) */
const falhar = (alvo = "") => {
  for (const k of Object.keys(state.erros)) delete state.erros[k];
  if (alvo) state.erros[alvo] = { code: "XX000", message: "synthetic private database failure" };
};
/** "tabela.operação" que "dá certo" mas não confirma nada (ACK vazio, como RLS silenciosa) */
const vazio = (...alvos: string[]) => state.vazios.splice(0, state.vazios.length, ...alvos);
function montar(rows: Row[], reminders: Row[] = []) {
  state.sb = makeSupabaseMock(
    {
      appointments: rows,
      appointment_reminders: reminders,
      idempotency_keys: [],
      marketplace_shops: [{ id: "shop-a", slug: "qa" }],
    },
    {
      gravar: true,
      unicas: { idempotency_keys: ["key"] },
      erros: state.erros,
      vazios: state.vazios,
      // a escolha do cliente (F4): aqui sempre o padrão, sem conta nem e-mail; a cascata tem teste próprio
      rpc: {
        // horário da própria pessoa (3278): nenhum fica "a conferir"
        brizu_horarios_a_conferir: () => ({ data: [], error: null }),
        // limite de mensagens da reserva sem login (3411): cabe, salvo no teste próprio
        brizu_aviso_da_reserva_liberado: () => ({ data: state.cabe, error: null }),
        brizu_lembretes_da_troca: () => ({ data: [], error: null }),
        brizu_aviso_do_atendimento: () => ({
          data: {
            usuario_id: null,
            email_destino: null,
            nome: null,
            modos: { whatsapp: "padrao", push: "padrao", email: "padrao" },
          },
          error: null,
        }),
      },
    },
  );
}
/**
 * Segunda execução depois de uma entrega sem confirmação. O lembrete segue na fila e avisa de novo; o
 * pedido de avaliação ficou RESERVADO (survey_sent_at) e sai da fila: avisou na primeira, não duplica,
 * e o reenvio é decisão da gerência (`reenviar`).
 */
const statusDaRepeticao = { review: 200, reminder: 503 } as const;
const linhas = () => state.sb!.tabelas.appointments!;
const reservas = () => state.sb!.tabelas.idempotency_keys!;
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendTextForShop: state.send }));
vi.mock("@/lib/atendimento/portao-do-envio.server", () => ({ consultarPortao: state.portao }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: state.rate,
  getClientIp: () => "synthetic-loopback",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
import { Route as Reviews } from "@/routes/api/public/hooks/review-requests";
import { Route as Reminders } from "@/routes/api/public/hooks/barber-reminders";
type Post = (context: { request: Request }) => Promise<Response>;
const routes = {
  review: (Reviews.options.server as { handlers: { POST: Post } }).handlers.POST,
  reminder: (Reminders.options.server as { handlers: { POST: Post } }).handlers.POST,
};
const request = (secret = "qa-synthetic-cron") => ({
  request: new Request("https://qa.example.invalid/job", {
    method: "POST",
    headers: { "x-cron-secret": secret },
  }),
});
function appointment(
  kind: "review" | "reminder" = "review",
  id = "appointment-a",
  shop = "shop-a",
): Row {
  return {
    id,
    shop_id: shop,
    client_id: "client-a",
    status: kind === "review" ? "completed" : "confirmed",
    starts_at: new Date(Date.now() + (kind === "review" ? -3 : 8) * 3600000).toISOString(),
    review_request_sent_at: null,
    survey_sent_at: null,
    confirmation_sent_at: null,
    reminder_24h_sent_at: null,
    reminder_2h_sent_at: null,
    shops: { name: "QA", slug: "qa", timezone: "America/Sao_Paulo" },
    clients: { name: "Sintético", phone: "5511999990000" },
  };
}
beforeEach(() => {
  // meio-dia em São Paulo: o pedido de avaliação só sai das 9h às 20h no fuso da loja, e o teste não
  // pode depender da hora em que o CI roda
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-24T15:00:00Z"));
  vi.stubEnv("CRON_SECRET", "qa-synthetic-cron");
  falhar();
  vazio();
  montar([appointment()]);
  state.send.mockReset().mockResolvedValue({ sent: true });
  state.portao.mockReset().mockResolvedValue("liberado");
  state.rate.mockReset().mockResolvedValue({ allowed: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("appointment messaging jobs delivery acknowledgement", () => {
  const LINHA =
    "Para marcar o mesmo de novo depois: https://brizu.example.com/agendar/qa?servico=serv-a&profissional=prof-a&via=whatsapp";
  it("confirmação e lembrete de 24 h levam o link de agendar de novo", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example.com");
    montar([
      {
        ...appointment("reminder"),
        starts_at: new Date(Date.now() + 24 * 3600000).toISOString(),
        service_id: "serv-a",
        professional_id: "prof-a",
      },
    ]);
    expect((await routes.reminder(request())).status).toBe(200);
    const textos = state.send.mock.calls.map((c) => String(c[2]));
    expect(textos).toHaveLength(2);
    expect(textos.filter((t) => t.split("\n").includes(LINHA))).toHaveLength(2);
  });
  it.each([
    ["não confirmou: o lembrete pede a resposta", null, true],
    ["já confirmou: não pede de novo", "2026-01-01T10:00:00Z", false],
  ])("%s", async (_caso, client_confirmed_at, pede) => {
    montar([
      {
        ...appointment("reminder"),
        starts_at: new Date(Date.now() + 24 * 3600000).toISOString(),
        client_confirmed_at,
      },
    ]);
    await routes.reminder(request());
    const lembrete = state.send.mock.calls
      .map((c) => String(c[2]))
      .find((t) => t.includes("Lembrete: você tem horário"))!;
    expect(lembrete.includes("Responda 1 para confirmar que vai.")).toBe(pede);
  });
  it("fora do limite do dia do número: não envia, não reserva a entrega e segue sem erro", async () => {
    montar([
      {
        ...appointment("reminder"),
        starts_at: new Date(Date.now() + 24 * 3600000).toISOString(),
      },
    ]);
    state.cabe = false;
    const r = await routes.reminder(request());
    state.cabe = true;
    expect(r.status).toBe(200);
    expect(state.send).not.toHaveBeenCalled();
    expect(state.sb!.tabelas.idempotency_keys).toEqual([]);
  });
  it("o lembrete leva o link para ver ou cancelar; o banco recebe só o hash", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example.com");
    montar([
      {
        ...appointment("reminder"),
        starts_at: new Date(Date.now() + 24 * 3600000).toISOString(),
      },
    ]);
    const chamadas: unknown[] = [];
    const avisoPadrao = {
      usuario_id: null,
      email_destino: null,
      nome: null,
      modos: { whatsapp: "padrao", push: "padrao", email: "padrao" },
    };
    state.sb!.rpc = vi.fn(async (nome: string, args: unknown) => {
      chamadas.push([nome, args]);
      if (nome === "brizu_horarios_a_conferir") return { data: [], error: null };
      return { data: nome === "brizu_aviso_do_atendimento" ? avisoPadrao : true, error: null };
    }) as never;
    await routes.reminder(request());
    const lembrete = state.send.mock.calls
      .map((c) => String(c[2]))
      .find((t) => t.includes("Lembrete: você tem horário"))!;
    const token = /https:\/\/brizu\.example\.com\/horario#t=([A-Za-z0-9_-]+)/.exec(lembrete)![1]!;
    expect(chamadas).toContainEqual([
      "brizu_criar_link_do_horario",
      { _appointment_id: "appointment-a", _hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(JSON.stringify(chamadas)).not.toContain(token);
  });
  it("loja fora da vitrine: a mensagem sai sem a linha", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example.com");
    montar([{ ...appointment("reminder"), service_id: "serv-a", professional_id: "prof-a" }]);
    state.sb!.tabelas.marketplace_shops = [];
    await routes.reminder(request());
    const textos = state.send.mock.calls.map((c) => String(c[2]));
    expect(textos.length).toBeGreaterThan(0);
    expect(textos.join()).not.toContain("/agendar/");
  });
  it("sem serviço no agendamento a mensagem sai sem a linha", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example.com");
    montar([appointment("reminder")]);
    await routes.reminder(request());
    const textos = state.send.mock.calls.map((c) => String(c[2]));
    expect(textos.length).toBeGreaterThan(0);
    expect(textos.join()).not.toContain("/agendar/");
  });
  it("does not mark reviews sent after a thrown delivery and reports uncertainty", async () => {
    state.send.mockRejectedValue(new Error("synthetic private provider failure"));
    const response = await routes.review(request());
    expect(response.status).toBe(503);
    expect(linhas()[0]!.review_request_sent_at).toBeNull();
    expect(await response.text()).not.toContain("private provider");
  });
  it("does not mark reviews sent when the shop cannot send", async () => {
    state.send.mockResolvedValue({ sent: false, skipped: "no_instance" });
    await routes.review(request());
    expect(linhas()[0]!.review_request_sent_at).toBeNull();
  });
  it("pedido de avaliação leva a finalidade avaliação do cliente; lembrete e confirmação, operacional", async () => {
    await routes.review(request());
    expect(state.portao).toHaveBeenCalledWith(
      "shop-a",
      { tipo: "avaliacao", clienteId: "client-a" },
      state.send.mock.calls[0]![1],
    );
    expect(state.send.mock.calls[0]![3]).toMatchObject({
      finalidade: { tipo: "avaliacao", clienteId: "client-a" },
    });
    state.send.mockClear();
    montar([appointment("reminder")]);
    await routes.reminder(request());
    expect(state.send.mock.calls.length).toBeGreaterThan(0);
    for (const c of state.send.mock.calls) {
      expect((c[3] as { finalidade: unknown }).finalidade).toEqual({ tipo: "operacional" });
    }
  });
  it("quem pediu para sair não recebe pedido de avaliação: nada sai e o pedido fica tratado", async () => {
    state.portao.mockResolvedValue("bloqueado");
    const response = await routes.review(request());
    expect(state.send).not.toHaveBeenCalled();
    expect(reservas().length).toBe(0);
    expect(linhas()[0]!.review_request_sent_at).not.toBeNull();
    expect(response.status).toBe(200);
    await routes.review(request());
    expect(state.send).not.toHaveBeenCalled();
  });
  it("portão fora do ar: nada sai e o pedido NÃO fica tratado (volta no próximo lote)", async () => {
    state.portao.mockResolvedValue("indisponivel");
    await routes.review(request());
    expect(state.send).not.toHaveBeenCalled();
    expect(linhas()[0]!.review_request_sent_at).toBeNull();
    state.portao.mockResolvedValue("liberado");
    await routes.review(request());
    expect(state.send).toHaveBeenCalledOnce();
  });
  it.each(["provider_not_configured", "portao_indisponivel"])(
    "falha nossa no envio (%s) é contada nas duas rotinas, sem ficar reservada",
    async (motivo) => {
      state.send.mockResolvedValue({ sent: false, skipped: motivo });
      expect(await (await routes.review(request())).json()).toMatchObject({ falhas: 1 });
      montar([appointment("reminder")]);
      const resposta = await routes.reminder(request());
      expect(resposta.status).toBe(200);
      expect((await resposta.json()).falhas).toBeGreaterThan(0);
      expect(reservas()).toHaveLength(0);
    },
  );
  it("pedido de avaliação com o portão fora do ar conta como falha", async () => {
    state.portao.mockResolvedValue("indisponivel");
    expect(await (await routes.review(request())).json()).toMatchObject({ falhas: 1 });
  });
  it("loja sem WhatsApp ou pessoa que saiu não são falha", async () => {
    state.send.mockResolvedValue({ sent: false, skipped: "not_connected" });
    expect(await (await routes.review(request())).json()).toMatchObject({ falhas: 0 });
    montar([appointment("reminder")]);
    expect(await (await routes.reminder(request())).json()).toMatchObject({ falhas: 0 });
  });
  it("o portão recusa na hora de enviar: libera a reserva, não marca e não conta como falha", async () => {
    state.send.mockResolvedValue({ sent: false, skipped: "envio_bloqueado" });
    await routes.review(request());
    expect(linhas()[0]!.review_request_sent_at).toBeNull();
    expect(reservas().length).toBe(0);
  });
  it("allows only one concurrent review delivery", async () => {
    await Promise.all([routes.review(request()), routes.review(request())]);
    expect(state.send).toHaveBeenCalledOnce();
  });
  it.each(["review", "reminder"] as const)(
    "%s rejects authentication before database/provider work",
    async (kind) => {
      montar([appointment(kind)]);
      expect((await routes[kind](request("wrong"))).status).toBe(401);
      expect(state.rate).not.toHaveBeenCalled();
      expect(state.send).not.toHaveBeenCalled();
      expect(reservas().length).toBe(0);
    },
  );
  it.each(["review", "reminder"] as const)(
    "%s reports query failure without exposing database details",
    async (kind) => {
      falhar("appointments.select");
      const response = await routes[kind](request());
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("private database");
      expect(state.send).not.toHaveBeenCalled();
    },
  );
  it.each(["review", "reminder"] as const)(
    "%s keeps uncertain deliveries blocked across replay",
    async (kind) => {
      montar([appointment(kind)]);
      state.send.mockResolvedValue({
        sent: false,
        skipped: "send_error:synthetic-private-response",
      });
      expect((await routes[kind](request())).status).toBe(503);
      expect((await routes[kind](request())).status).toBe(statusDaRepeticao[kind]);
      expect(state.send).toHaveBeenCalledOnce();
      expect(state.send).toHaveBeenCalledWith(
        "shop-a",
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ retries: 0 }),
      );
      const claim = reservas()[0]!;
      expect(claim.expires_at).toBe("infinity");
      expect(claim.response_body).toMatchObject({ state: "delivery_uncertain" });
      expect(JSON.stringify(claim)).not.toContain("private-response");
      expect(JSON.stringify(claim)).not.toContain("5511999990000");
      expect(linhas()[0]!.review_request_sent_at).toBeNull();
      expect(linhas()[0]!.confirmation_sent_at).toBeNull();
      if (kind === "review") expect(linhas()[0]!.survey_sent_at).toEqual(expect.any(String));
    },
  );
  it("retries only a known failure before dispatch and marks after subsequent acknowledgement", async () => {
    state.send
      .mockResolvedValueOnce({ sent: false, skipped: "provider_not_configured" })
      .mockResolvedValueOnce({ sent: true });
    expect((await routes.review(request())).status).toBe(200);
    expect(reservas().length).toBe(0);
    expect((await routes.review(request())).status).toBe(200);
    expect(linhas()[0]!.review_request_sent_at).toEqual(expect.any(String));
    expect((await routes.review(request())).status).toBe(200);
    expect(state.send).toHaveBeenCalledTimes(2);
  });
  it.each(["review", "reminder"] as const)(
    "%s preserves claim if an acknowledged delivery marker cannot be saved",
    async (kind) => {
      montar([appointment(kind)]);
      // o banco cai DEPOIS do envio: a reserva do pedido, antes dele, entrou
      state.send.mockImplementationOnce(async () => {
        falhar("appointments.update");
        return { sent: true };
      });
      expect((await routes[kind](request())).status).toBe(503);
      expect(reservas()[0]!.response_body).toMatchObject({
        state: "provider_acknowledged",
      });
      falhar();
      expect((await routes[kind](request())).status).toBe(statusDaRepeticao[kind]);
      expect(state.send).toHaveBeenCalledOnce();
    },
  );
  it("does not dispatch without a persisted claim and reports release/receipt failures", async () => {
    falhar("idempotency_keys.insert");
    expect((await routes.review(request())).status).toBe(503);
    expect(state.send).not.toHaveBeenCalled();
    falhar("idempotency_keys.delete");
    state.send.mockResolvedValueOnce({ sent: false, skipped: "not_connected" });
    expect((await routes.review(request())).status).toBe(503);
    expect(reservas().length).toBe(1);
    // recuperação manual: sem a reserva da entrega e sem a do pedido, ele volta para a fila
    reservas().length = 0;
    linhas()[0]!.survey_sent_at = null;
    falhar("idempotency_keys.update");
    state.send.mockResolvedValueOnce({ sent: true });
    state.send.mockClear();
    expect((await routes.review(request())).status).toBe(503);
    // a reserva nova entrou e o envio aconteceu; quem falhou foi o recibo
    expect(state.send).toHaveBeenCalledOnce();
    expect(reservas()).toHaveLength(1);
    expect(linhas()[0]!.review_request_sent_at).toBeNull();
  });
  it("a reserva já existente de OUTRO escopo bloqueia o envio (não reaproveita chave alheia)", async () => {
    reservas().push({
      key: "barber-appointment-delivery:v1:shop-a:appointment-a:review",
      scope: "outro_escopo",
      response_status: 200,
      response_body: { state: "sent" },
    });
    expect((await routes.review(request())).status).toBe(503);
    expect(state.send).not.toHaveBeenCalled();
  });
  it("reserva já existente e não concluída: não reenvia (recuperação manual)", async () => {
    reservas().push({
      key: "barber-appointment-delivery:v1:shop-a:appointment-a:review",
      scope: "barber_appointment_delivery_v1",
      response_status: 202,
      response_body: { state: "processing" },
    });
    expect((await routes.review(request())).status).toBe(503);
    expect(state.send).not.toHaveBeenCalled();
    expect(linhas()[0]!.review_request_sent_at).toBeNull();
  });
  it.each([
    ["idempotency_keys.delete", "liberar a reserva"],
    ["idempotency_keys.update", "o recibo"],
    ["appointments.update", "o marcador"],
  ])("ACK vazio em %s (%s) não conta como gravado", async (alvo) => {
    // o ACK vazio começa no envio: a reserva do pedido, antes dele, entrou
    state.send.mockImplementationOnce(async () => {
      vazio(alvo);
      return alvo === "idempotency_keys.delete"
        ? { sent: false, skipped: "not_connected" }
        : { sent: true };
    });
    expect((await routes.review(request())).status).toBe(503);
    expect(linhas()[0]!.review_request_sent_at).toBeNull();
    expect(linhas()[0]!.survey_sent_at).toEqual(expect.any(String));
    vazio();
    expect((await routes.review(request())).status).toBe(statusDaRepeticao.review);
    expect(state.send).toHaveBeenCalledOnce();
  });
  it("reserva do WhatsApp no formato antigo (sem canal) continua valendo: não sai de novo", async () => {
    montar([
      {
        ...appointment("reminder"),
        starts_at: new Date(Date.now() + 24 * 3600000).toISOString(),
        confirmation_sent_at: new Date().toISOString(),
      },
    ]);
    reservas().push({
      key: "barber-appointment-delivery:v1:shop-a:appointment-a:reminder_24h",
      scope: "barber_appointment_delivery_v1",
      response_status: 200,
      response_body: { state: "sent", kind: "reminder_24h" },
    });
    expect((await routes.reminder(request())).status).toBe(200);
    expect(state.send).not.toHaveBeenCalled();
    expect(linhas()[0]!.reminder_24h_sent_at).toBeTruthy();
    expect(reservas()).toHaveLength(1);
  });

  it("marca o envio só no agendamento da loja (mesmo id em outra loja fica intacto)", async () => {
    // A linha de shop-b NÃO é elegível de propósito: se fosse, o próprio envio dela
    // a marcaria e o teste não provaria nada. Inelegível, só um UPDATE do marcador
    // sem o filtro de loja (eq("id") apenas) a alcançaria — prova de mutação.
    const outra = { ...appointment("review", "appointment-a", "shop-b"), status: "confirmed" };
    montar([appointment(), outra]);
    expect((await routes.review(request())).status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
    expect(linhas().find((r) => r.shop_id === "shop-a")!.review_request_sent_at).toEqual(
      expect.any(String),
    );
    expect(linhas().find((r) => r.shop_id === "shop-b")!.review_request_sent_at).toBeNull();
  });
  it("deduplicates two concurrent reminder invocations and isolates different shops", async () => {
    montar([appointment("reminder"), appointment("reminder", "appointment-b", "shop-b")]);
    await Promise.all([routes.reminder(request()), routes.reminder(request())]);
    expect(state.send).toHaveBeenCalledTimes(2);
    expect(reservas().length).toBe(2);
    expect(linhas().every((row) => typeof row.confirmation_sent_at === "string")).toBe(true);
    expect(
      reservas()
        .map((r) => String(r.key))
        .some((key) => key.includes(":shop-b:appointment-b:confirmation")),
    ).toBe(true);
  });
  it("leaves appointments without a destination unmarked and does not create a claim", async () => {
    linhas()[0]!.clients = { name: "Sintético", phone: null };
    expect((await routes.review(request())).status).toBe(200);
    expect(linhas()[0]!.review_request_sent_at).toBeNull();
    expect(reservas().length).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
  });

  it("executes configured WhatsApp templates with durable per-template idempotency", async () => {
    const row = appointment("reminder");
    row.starts_at = new Date(Date.now() + 60 * 60_000).toISOString();
    row.confirmation_sent_at = new Date().toISOString();
    montar(
      [row],
      [
        {
          id: "reminder-custom-a",
          shop_id: "shop-a",
          active: true,
          channel: "whatsapp",
          offset_minutes: 60,
          template: "Oi {cliente}, seu horário na {barbearia} ({empresa}) é {hora}.",
        },
      ],
    );

    const first = await routes.reminder(request());
    expect(first.status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
    expect(state.send).toHaveBeenCalledWith(
      "shop-a",
      "5511999990000",
      expect.stringMatching(/^Oi Sintético, seu horário na QA \(QA\) é /),
      expect.objectContaining({ retries: 0 }),
    );
    expect(reservas().map((r) => String(r.key))).toContain(
      "barber-appointment-delivery:v1:shop-a:appointment-a:custom_reminder:reminder-custom-a",
    );

    const second = await routes.reminder(request());
    expect(second.status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
    expect((await second.json()).configured).toMatchObject({ replayed: 1, recoveryRequired: 0 });
  });

  it("percorre todas as configurações ativas, além de uma página (antes: só as 100 primeiras)", async () => {
    const row = appointment("reminder");
    row.starts_at = new Date(Date.now() + 60 * 60_000).toISOString();
    row.confirmation_sent_at = new Date().toISOString();
    montar(
      [row],
      Array.from({ length: 250 }, (_, i) => ({
        id: `reminder-${String(i).padStart(3, "0")}`,
        shop_id: "shop-a",
        active: true,
        channel: "whatsapp",
        offset_minutes: 60,
        template: `Lembrete ${i} para {cliente}`,
      })),
    );

    const res = await routes.reminder(request());
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.configured).toMatchObject({ configurations: 250, sent: 250 });
    expect(corpo.pendentes).toBe(false);
    expect(state.send).toHaveBeenCalledTimes(250);
  });
  describe("hora da loja nas mensagens (R62, fuso por estabelecimento)", () => {
    // agora = 24/12 15:00Z: 12:00 em Brasília, 11:00 em Manaus
    const naLoja = (timezone: string | null, starts_at: string, extra: Row = {}): Row => ({
      ...appointment("reminder"),
      starts_at,
      shops: { name: "QA", slug: "qa", timezone },
      ...extra,
    });
    const JA_CONFIRMADO = { confirmation_sent_at: "2026-12-20T10:00:00Z" };
    const textos = () => state.send.mock.calls.map((c) => String(c[2]).split("\n")[0]);

    it.each([
      ["America/Manaus", "25/12 às 11:00", "horário de Manaus"],
      ["America/Rio_Branco", "25/12 às 10:00", "horário do Acre"],
      ["America/Noronha", "25/12 às 13:00", "horário de Fernando de Noronha"],
      ["America/Sao_Paulo", "25/12 às 12:00", null],
      ["America/Bahia", "25/12 às 12:00", null],
    ])("%s: lembrete de 24 h e confirmação", async (fuso, quando, relogio) => {
      montar([naLoja(fuso, "2026-12-25T15:00:00Z")]);
      expect((await routes.reminder(request())).status).toBe(200);
      expect(textos()).toEqual([
        `Olá Sintético! Lembrete: você tem horário em QA amanhã (${quando}${relogio ? `, ${relogio}` : ""}).`,
        `Olá Sintético! Seu horário em QA está confirmado para ${quando}${relogio ? ` (${relogio})` : ""}. Até lá!`,
      ]);
    });

    it("Manaus: lembrete de 2 h", async () => {
      montar([naLoja("America/Manaus", "2026-12-24T17:00:00Z", JA_CONFIRMADO)]);
      await routes.reminder(request());
      expect(textos()).toEqual([
        "Olá Sintético! Lembrete: você tem horário em QA em ~2h (24/12 às 13:00, horário de Manaus).",
      ]);
    });

    it("Manaus: 23:30 de lá fica no dia de lá (em Brasília já é o seguinte)", async () => {
      montar([naLoja("America/Manaus", "2026-12-27T03:30:00Z")]);
      await routes.reminder(request());
      expect(textos()).toEqual([
        "Olá Sintético! Seu horário em QA está confirmado para 26/12 às 23:30 (horário de Manaus). Até lá!",
      ]);
    });

    it("Manaus: a série traz todas as datas na hora de lá e o relógio uma vez só", async () => {
      const serie = { recurrence_rule: "FREQ=WEEKLY", recurrence_parent_id: null };
      montar([
        naLoja("America/Manaus", "2026-12-28T14:00:00Z", { id: "origem", ...serie }),
        naLoja("America/Manaus", "2027-01-04T14:00:00Z", {
          id: "repeticao",
          recurrence_parent_id: "origem",
        }),
      ]);
      await routes.reminder(request());
      expect(textos()).toEqual([
        "Olá Sintético! Seus 2 horários em QA estão confirmados: 28/12 às 10:00; 04/01 às 10:00 (horário de Manaus). Até lá!",
      ]);
    });

    it.each([
      ["America/Manaus", "É 24/12, 12:00 (horário de Manaus)"],
      ["America/Sao_Paulo", "É 24/12, 13:00"],
    ])("%s: lembrete personalizado", async (fuso, esperado) => {
      montar(
        [naLoja(fuso, "2026-12-24T16:00:00Z", JA_CONFIRMADO)],
        [
          {
            id: "personalizado",
            shop_id: "shop-a",
            active: true,
            channel: "whatsapp",
            offset_minutes: 60,
            template: "É {data}, {hora}",
          },
        ],
      );
      await routes.reminder(request());
      expect(textos()).toEqual([esperado]);
    });

    it("toda consulta da rotina que traz a loja pede o fuso dela", async () => {
      // o banco simulado devolve o fuso mesmo sem ser pedido; o de verdade, não
      const pedidos: string[] = [];
      const tabela = state.sb!.from;
      state.sb!.from = (nome) => {
        const consulta = tabela(nome);
        const select = consulta.select as (...args: unknown[]) => unknown;
        consulta.select = (...args: unknown[]) => {
          const colunas = String(args[0]);
          if (nome === "appointments" && colunas.includes("shops(")) pedidos.push(colunas);
          return select(...args);
        };
        return consulta;
      };
      state.sb!.tabelas.appointment_reminders = [
        {
          id: "personalizado",
          shop_id: "shop-a",
          active: true,
          channel: "whatsapp",
          offset_minutes: 60,
          template: "É {hora}",
        },
      ];
      await routes.reminder(request());
      // personalizado, 2 h, 24 h e confirmação
      expect(pedidos).toHaveLength(4);
      for (const colunas of pedidos) expect(colunas).toMatch(/shops\([^)]*\btimezone\b/);
    });

    it.each([
      ["sem fuso", null],
      ["fuso inválido", "Marte/Base"],
    ])("%s: nada sai com hora adivinhada, e a rotina acusa", async (_caso, fuso) => {
      const personalizado = {
        id: "personalizado",
        shop_id: "shop-a",
        active: true,
        channel: "whatsapp",
        offset_minutes: 24 * 60,
        template: "É {hora}",
      };
      montar([naLoja(fuso, "2026-12-25T15:00:00Z")], [personalizado]);
      const resposta = await routes.reminder(request());
      expect(resposta.status).toBe(503);
      expect(state.send).not.toHaveBeenCalled();
      expect(reservas()).toHaveLength(0);
      expect(linhas()[0]!.reminder_24h_sent_at).toBeNull();
      expect(linhas()[0]!.confirmation_sent_at).toBeNull();
    });
  });
  describe("lembrete que a troca de fuso faria pular (20261124003548)", () => {
    /** já passou da janela de 24 h, da de 2 h e da de 3 h: só a lista do banco o alcança */
    const perto = (id: string, minutos: number) => ({
      ...appointment("reminder", id),
      starts_at: new Date(Date.now() + minutos * 60_000).toISOString(),
      confirmation_sent_at: new Date().toISOString(),
    });
    const listar = (lista: Row[], erro: { code: string } | null = null) => {
      const antes = state.sb!.rpc;
      const trocado = (nome: string, args?: unknown) =>
        nome === "brizu_lembretes_da_troca"
          ? Promise.resolve({ data: erro ? null : lista, error: erro })
          : antes(nome, args);
      state.sb!.rpc = trocado as unknown as typeof antes;
    };
    const da = (id: string, tipo: string, lembrete: string | null = null) => ({
      appointment_id: id,
      shop_id: "shop-a",
      tipo,
      lembrete_id: lembrete,
    });
    const textos = () => state.send.mock.calls.map((c) => String(c[2]).split("\n")[0]);

    it("sai uma vez, diz que é em breve, e só para quem está na lista", async () => {
      montar(
        [perto("de-2h", 70), perto("de-24h", 22 * 60), perto("de-3h", 150), perto("fora", 75)],
        [
          {
            id: "reminder-3h",
            shop_id: "shop-a",
            active: true,
            channel: "whatsapp",
            offset_minutes: 180,
            template: "Faltam poucas horas: {hora}.",
          },
        ],
      );
      listar([da("de-2h", "2h"), da("de-24h", "24h"), da("de-3h", "configurado", "reminder-3h")]);

      const primeira = await routes.reminder(request());
      expect(primeira.status).toBe(200);
      expect((await primeira.json()).daTroca).toMatchObject({ sent: 3, recoveryRequired: 0 });
      expect(textos()).toHaveLength(3);
      expect(textos().filter((t) => t.includes("em breve ("))).toHaveLength(2);
      expect(textos().filter((t) => t.startsWith("Faltam poucas horas: 14:30"))).toHaveLength(1);
      const linha = (id: string) => linhas().find((l) => l.id === id)!;
      expect(linha("de-2h").reminder_2h_sent_at).not.toBeNull();
      expect(linha("de-24h").reminder_24h_sent_at).not.toBeNull();
      expect(linha("fora").reminder_2h_sent_at).toBeNull();

      // o banco ainda lista (o personalizado não tem marca no horário): a chave impede o segundo
      expect((await routes.reminder(request())).status).toBe(200);
      expect(state.send).toHaveBeenCalledTimes(3);
    });

    it("a lista fora do ar pede nova tentativa e não segura os outros lembretes", async () => {
      montar([perto("de-2h", 120)]);
      listar([], { code: "57014" });
      expect((await routes.reminder(request())).status).toBe(503);
      expect(textos()).toHaveLength(1);
      expect(textos()[0]).toContain("em ~2h");
    });
  });

  it("lembrete de 2h leva o mapa da loja e como remarcar (G6, item 10)", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.com.br");
    const comConta = appointment("reminder", "appointment-conta");
    comConta.starts_at = new Date(Date.now() + 2 * 3600_000).toISOString();
    comConta.confirmation_sent_at = new Date().toISOString();
    comConta.shops = {
      name: "QA",
      slug: "qa",
      timezone: "America/Sao_Paulo",
      latitude: -15.75,
      longitude: -48.27,
    };
    comConta.clients = {
      name: "Sintético",
      phone: "5511999990000",
      user_id: "user-a",
      auth_user_id: null,
    };
    const semConta: Row = { ...comConta, id: "appointment-sem-conta" };
    semConta.clients = {
      name: "Balcão",
      phone: "5511999990001",
      user_id: null,
      auth_user_id: null,
    };
    montar([comConta, semConta]);

    const res = await routes.reminder(request());
    expect(res.status).toBe(200);
    const textos = state.send.mock.calls.map((c) => String(c[2]));
    const doComConta = textos.find((t) => t.startsWith("Olá Sintético!"));
    const doSemConta = textos.find((t) => t.startsWith("Olá Balcão!"));
    expect(doComConta).toContain(
      "Como chegar: https://www.google.com/maps/dir/?api=1&destination=-15.75%2C-48.27",
    );
    expect(doComConta).toContain(
      "Precisa remarcar ou cancelar? Pelo app: https://brizu.com.br/app, ou responda esta mensagem.",
    );
    expect(doSemConta).toContain("Precisa remarcar ou cancelar? Responda esta mensagem.");
  });
  it("falha numa etapa não impede as outras: o lembrete de 2h sai mesmo com as configurações fora", async () => {
    const row = appointment("reminder");
    row.starts_at = new Date(Date.now() + 2 * 3600_000).toISOString();
    row.confirmation_sent_at = new Date().toISOString();
    montar([row]);
    falhar("appointment_reminders.select");

    const res = await routes.reminder(request());
    // a etapa que falhou pede recuperação (503), mas o lembrete de 2h saiu
    expect(res.status).toBe(503);
    const corpo = await res.json();
    expect(corpo.configured).toMatchObject({ falhou: true });
    expect(corpo.r2).toMatchObject({ sent: 1 });
    expect(state.send).toHaveBeenCalledOnce();
  });
});

/*
 * Confirmação de uma SÉRIE (tela "Repetir", R021): UMA mensagem com todas as
 * datas pendentes da série, nunca uma por repetição; idempotência pela série;
 * uma data que entra na série depois manda só a confirmação dela.
 */
describe("confirmação da série (uma mensagem só)", () => {
  const HORA = 3600_000;
  function serie(): Row[] {
    const pai = appointment("reminder", "serie-pai");
    pai.recurrence_rule = "FREQ=WEEKLY;COUNT=3";
    pai.recurrence_parent_id = null;
    pai.confirmation_sent_at = new Date().toISOString(); // o original já foi confirmado
    const filhos = [1, 2, 3].map((semana) => {
      const f = appointment("reminder", `serie-filho-${semana}`);
      f.starts_at = new Date(Date.now() + 8 * HORA + semana * 7 * 24 * HORA).toISOString();
      f.recurrence_parent_id = "serie-pai";
      f.recurrence_rule = "FREQ=WEEKLY";
      f.payment_hold_until = null;
      return f;
    });
    return [pai, ...filhos];
  }

  it("as 3 repetições pendentes saem numa mensagem só, com as 3 datas, e ficam marcadas", async () => {
    montar(serie());
    const res = await routes.reminder(request());
    expect(res.status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
    const texto = state.send.mock.calls[0]![2] as string;
    expect(texto).toContain("Seus 3 horários em QA estão confirmados:");
    for (const id of ["serie-filho-1", "serie-filho-2", "serie-filho-3"]) {
      expect(linhas().find((l) => l.id === id)!.confirmation_sent_at).toEqual(expect.any(String));
    }
    const chave = reservas().find((r) => String(r.key).includes(":serie:serie-pai:"));
    expect(chave?.response_body).toMatchObject({
      state: "sent",
      ids: ["serie-filho-1", "serie-filho-2", "serie-filho-3"],
    });
    // nada pendente na execução seguinte
    await routes.reminder(request());
    expect(state.send).toHaveBeenCalledOnce();
  });

  it("uma data que entra na série depois manda só a confirmação dela, sem reenviar a série", async () => {
    montar(serie());
    await routes.reminder(request());
    expect(state.send).toHaveBeenCalledOnce();
    const tardia = appointment("reminder", "serie-filho-tardio");
    tardia.starts_at = new Date(Date.now() + 8 * HORA + 28 * 24 * HORA).toISOString();
    tardia.recurrence_parent_id = "serie-pai";
    tardia.recurrence_rule = "FREQ=WEEKLY";
    tardia.payment_hold_until = null;
    linhas().push(tardia);
    await routes.reminder(request());
    expect(state.send).toHaveBeenCalledTimes(2);
    const texto = state.send.mock.calls[1]![2] as string;
    expect(texto).toContain("Seu horário em QA está confirmado para");
    expect(texto).not.toContain("Seus");
    expect(linhas().find((l) => l.id === "serie-filho-tardio")!.confirmation_sent_at).toEqual(
      expect.any(String),
    );
  });

  it("entrega incerta da série não sai de novo, nem por repetição", async () => {
    montar(serie());
    state.send.mockRejectedValue(new Error("synthetic private provider failure"));
    expect((await routes.reminder(request())).status).toBe(503);
    expect((await routes.reminder(request())).status).toBe(503);
    expect(state.send).toHaveBeenCalledOnce();
    for (const id of ["serie-filho-1", "serie-filho-2", "serie-filho-3"]) {
      expect(linhas().find((l) => l.id === id)!.confirmation_sent_at).toBeNull();
    }
  });

  it("marcação que cai depois do aceite do provedor termina na execução seguinte, sem reenviar", async () => {
    montar(serie());
    falhar("appointments.update");
    expect((await routes.reminder(request())).status).toBe(503);
    expect(state.send).toHaveBeenCalledOnce();
    // um UPDATE só: nenhuma data ficou marcada pela metade
    for (const id of ["serie-filho-1", "serie-filho-2", "serie-filho-3"]) {
      expect(linhas().find((l) => l.id === id)!.confirmation_sent_at).toBeNull();
    }
    falhar();
    await routes.reminder(request());
    expect(state.send).toHaveBeenCalledOnce();
    for (const id of ["serie-filho-1", "serie-filho-2", "serie-filho-3"]) {
      expect(linhas().find((l) => l.id === id)!.confirmation_sent_at).toEqual(expect.any(String));
    }
    const chave = reservas().find((r) => String(r.key).includes(":serie:serie-pai:"));
    expect(chave?.response_status).toBe(200);
    expect(chave?.response_body).toMatchObject({ state: "sent" });
  });

  it("o agendamento avulso continua com a confirmação dele", async () => {
    const avulso = appointment("reminder", "avulso-1");
    avulso.payment_hold_until = null;
    montar([...serie(), avulso]);
    await routes.reminder(request());
    expect(state.send).toHaveBeenCalledTimes(2);
    const textos = state.send.mock.calls.map((c) => c[2] as string);
    expect(textos.filter((t) => t.includes("Seus 3 horários"))).toHaveLength(1);
    expect(textos.filter((t) => t.includes("Seu horário em QA está confirmado"))).toHaveLength(1);
  });
});

describe("R61: o aviso diz de quem é o horário", () => {
  const confirmacaoDoFilho = () => ({
    ...appointment("reminder"),
    atendido_nome: "Pedro Henrique",
  });
  const lembreteDoFilho = () => ({
    ...appointment("reminder", "appointment-b"),
    starts_at: new Date(Date.now() + 24 * 3600000).toISOString(),
    confirmation_sent_at: "2026-01-01T10:00:00Z",
    atendido_nome: "Pedro Henrique",
  });
  const textos = () => state.send.mock.calls.map((c) => String(c[2]));

  it("confirmação e lembrete de 24 h do filho: 'Pedro', só o primeiro nome", async () => {
    montar([confirmacaoDoFilho(), lembreteDoFilho()]);
    await routes.reminder(request());
    expect(
      textos().some((t) => t.includes("Olá Sintético! O horário de Pedro em QA está confirmado")),
    ).toBe(true);
    expect(
      textos().some((t) => t.includes("Olá Sintético! Lembrete: Pedro tem horário em QA amanhã")),
    ).toBe(true);
    expect(textos().join("\n")).not.toContain("Henrique");
  });

  it("horário a conferir (número trocado): nem o nome da ficha, nem o do atendido, nem o link", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example.com");
    montar([confirmacaoDoFilho(), lembreteDoFilho()]);
    const avisoPadrao = {
      usuario_id: null,
      email_destino: null,
      nome: null,
      modos: { whatsapp: "padrao", push: "padrao", email: "padrao" },
    };
    state.sb!.rpc = vi.fn(async (nome: string) => {
      if (nome === "brizu_horarios_a_conferir")
        return { data: ["appointment-a", "appointment-b"], error: null };
      return { data: nome === "brizu_aviso_do_atendimento" ? avisoPadrao : true, error: null };
    }) as never;
    await routes.reminder(request());
    expect(textos().length).toBeGreaterThan(0);
    for (const t of textos()) {
      expect(t).not.toContain("Pedro");
      expect(t).not.toContain("Sintético");
      expect(t).not.toContain("/horario");
    }
  });

  it("série do filho: a mensagem única diz de quem são os horários, só o primeiro nome", async () => {
    const origem = {
      ...appointment("reminder", "origem"),
      recurrence_rule: "FREQ=WEEKLY",
      recurrence_parent_id: null,
      atendido_nome: "Pedro Henrique",
    };
    const repeticao = {
      ...appointment("reminder", "repeticao"),
      starts_at: new Date(Date.now() + 8 * 3600000 + 7 * 24 * 3600000).toISOString(),
      recurrence_parent_id: "origem",
      atendido_nome: "Pedro Henrique",
    };
    montar([origem, repeticao]);
    await routes.reminder(request());
    const serie = textos().find((t) => /horários de Pedro .* estão confirmados/.test(t));
    expect(serie).toBeDefined();
    expect(serie).not.toContain("Henrique");
    expect(serie).not.toMatch(/Seus \d horários/);
  });

  it("série de quem herdou o número: sem o nome da ficha e sem o link (3278)", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example.com");
    const origem = {
      ...appointment("reminder", "origem"),
      recurrence_rule: "FREQ=WEEKLY",
      recurrence_parent_id: null,
      atendido_nome: "Pedro Henrique",
    };
    const repeticao = {
      ...appointment("reminder", "repeticao"),
      starts_at: new Date(Date.now() + 8 * 3600000 + 7 * 24 * 3600000).toISOString(),
      recurrence_parent_id: "origem",
      atendido_nome: "Pedro Henrique",
    };
    montar([origem, repeticao]);
    const avisoPadrao = {
      usuario_id: null,
      email_destino: null,
      nome: null,
      modos: { whatsapp: "padrao", push: "padrao", email: "padrao" },
    };
    state.sb!.rpc = vi.fn(async (nome: string) => {
      if (nome === "brizu_horarios_a_conferir")
        return { data: ["origem", "repeticao"], error: null };
      return { data: nome === "brizu_aviso_do_atendimento" ? avisoPadrao : true, error: null };
    }) as never;
    await routes.reminder(request());
    const serie = textos().find((t) => t.includes("horários em QA estão confirmados"));
    expect(serie).toBeDefined();
    expect(serie).not.toContain("Sintético");
    expect(serie).not.toContain("Pedro");
    expect(serie).not.toContain("/horario");
  });

  it("série com o número em conciliação: nem nome da ficha, nem do atendido, nem link", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example.com");
    const base = appointment("reminder", "origem");
    const origem = {
      ...base,
      clients: { ...(base.clients as Row), telefone_em_conciliacao: true },
      recurrence_rule: "FREQ=WEEKLY",
      recurrence_parent_id: null,
      atendido_nome: "Pedro Henrique",
    };
    const repeticao = {
      ...origem,
      id: "repeticao",
      starts_at: new Date(Date.now() + 8 * 3600000 + 7 * 24 * 3600000).toISOString(),
      recurrence_rule: null,
      recurrence_parent_id: "origem",
    };
    montar([origem, repeticao]);
    await routes.reminder(request());
    const serie = textos().find((t) => t.includes("horários em QA estão confirmados"));
    expect(serie).toBeDefined();
    expect(serie).not.toContain("Sintético");
    expect(serie).not.toContain("Pedro");
    expect(serie).not.toContain("/horario");
  });

  it("lembrete personalizado da loja ganha a linha de quem é o horário", async () => {
    const lembrete = {
      ...appointment("reminder"),
      starts_at: new Date(Date.now() + 60 * 60_000).toISOString(),
      confirmation_sent_at: "2026-01-01T10:00:00Z",
      atendido_nome: "Lia Souza",
    };
    montar(
      [lembrete],
      [
        {
          id: "rem-a",
          shop_id: "shop-a",
          active: true,
          channel: "whatsapp",
          offset_minutes: 60,
          template: "Olá {cliente}, até {hora}!",
        },
      ],
    );
    await routes.reminder(request());
    const personalizado = textos().find((t) => t.startsWith("Olá Sintético, até"));
    expect(personalizado).toContain("\nEste horário é de Lia.");
  });
});
