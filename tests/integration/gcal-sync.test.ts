import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  upsertEventForAppointment,
  deleteEventForAppointment,
} from "../../src/lib/google/google-calendar.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import {
  iniciarEnvioGoogle,
  terminarEnvioGoogle,
} from "../../src/lib/quest/google-calendar-api.server";
import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): appointments é uma
 * tabela de verdade com o MESMO id em duas lojas (só o da loja pedida é lido e
 * limpo) e a gravação atômica do ID do evento (brizu_gravar_evento_google) é
 * uma RPC registrada. O Google é o fetch simulado; o registro do envio
 * (iniciar/terminar) continua simulado no módulo da API.
 */
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  /** resposta da gravação atômica: "ok" | "mudou" | "ja_tem" | { data, error } */
  gravacao: "ok" as unknown,
}));
vi.mock("../../src/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("../../src/lib/quest/google-calendar-api.server", () => ({
  getCalendarTokenRow: vi.fn().mockResolvedValue({ calendar_id: "primary" }),
  getValidAccessToken: vi.fn().mockResolvedValue("valid-token"),
  // registro do envio (a desconexão espera os envios registrados)
  iniciarEnvioGoogle: vi.fn().mockResolvedValue("envio-1"),
  terminarEnvioGoogle: vi.fn().mockResolvedValue(undefined),
}));

type Linha = Record<string, unknown>;
const agendamento = (extra: Linha = {}): Linha => ({
  id: "apt-a",
  shop_id: "shop-a",
  professional_id: "prof-123",
  starts_at: "2026-09-30T12:00:00Z",
  ends_at: "2026-09-30T12:30:00Z",
  status: "confirmed",
  google_event_id: null,
  notes: null,
  // relações embutidas do select (clients(name, phone), services(name))
  clients: { name: "Cliente", phone: "1" },
  services: { name: "Corte" },
  ...extra,
});
/** mesmo id, OUTRA loja: nunca pode ser lido nem limpo pela loja A */
const deOutraLoja = (extra: Linha = {}): Linha =>
  agendamento({
    shop_id: "shop-b",
    professional_id: "prof-b",
    google_event_id: "evt-da-b",
    ...extra,
  });

type Extra = Parameters<typeof makeSupabaseMock>[1];
function montar(apts: Linha[], extra: Extra = {}) {
  estado.sb = makeSupabaseMock(
    {
      appointments: apts,
      professional_calendar_tokens: [
        { professional_id: "prof-123", provider: "google", state: "CONNECTED" },
      ],
    },
    {
      gravar: true,
      rpc: {
        // Modela a função atômica: "ok" grava o ID na linha (loja + agendamento
        // pedidos); os outros resultados não gravam nada.
        brizu_gravar_evento_google: (entrada: unknown) => {
          const args = entrada as Record<string, unknown>;
          if (estado.gravacao === "ok") {
            const linha = estado.sb!.tabelas.appointments!.find(
              (l) => l.id === args.p_appointment && l.shop_id === args.p_shop,
            );
            if (linha) linha.google_event_id = args.p_event_id;
          }
          return estado.gravacao;
        },
      },
      ...extra,
    },
  );
}
const linhaA = (id = "apt-a") =>
  estado.sb!.tabelas.appointments!.find((l) => l.id === id && l.shop_id === "shop-a")!;
const linhaB = () => estado.sb!.tabelas.appointments!.find((l) => l.shop_id === "shop-b")!;
const gravacoes = () =>
  estado.sb!.chamadasRpc.filter((c) => c.nome === "brizu_gravar_evento_google");
const chamadasGoogle = () =>
  vi
    .mocked(fetch)
    .mock.calls.map(([u, init]) => [String(u), (init as { method?: string } | undefined)?.method]);

describe("Google Calendar Appointment Sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(iniciarEnvioGoogle).mockResolvedValue("envio-1");
    estado.gravacao = "ok";
    montar([agendamento(), deOutraLoja()]);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a loja é obrigatória: a leitura sempre filtra id E loja, e grava na loja e no profissional DO agendamento", async () => {
    montar([agendamento()]);
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "g-com-loja" }), { status: 200 }),
    );
    expect(await upsertEventForAppointment("apt-a", "shop-a")).toMatchObject({
      ok: true,
      eventId: "g-com-loja",
    });
    const leitura = estado.sb!.chamadas.find(
      (c) => c.tabela === "appointments" && c.operacao === "select",
    )!;
    expect(leitura.filtros).toEqual([
      ["eq", "id", "apt-a"],
      ["eq", "shop_id", "shop-a"],
    ]);
    expect(gravacoes()[0]!.args).toMatchObject({
      p_appointment: "apt-a",
      p_shop: "shop-a",
      p_professional: "prof-123",
    });
    expect(linhaA().google_event_id).toBe("g-com-loja");

    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await deleteEventForAppointment("apt-a", "shop-a")).toMatchObject({ ok: true });
    expect(linhaA().google_event_id).toBeNull();
  });

  it("cancelado: o espelho apaga o evento em vez de atualizar, e solta o id", async () => {
    montar([agendamento({ status: "canceled", google_event_id: "evt-a" }), deOutraLoja()]);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await upsertEventForAppointment("apt-a", "shop-a")).toEqual({ ok: true });
    expect(chamadasGoogle()).toEqual([[expect.stringContaining("/events/evt-a"), "DELETE"]]);
    expect(linhaA().google_event_id).toBeNull();
    expect(linhaB().google_event_id).toBe("evt-da-b");
  });
  it.each([404, 410])(
    "cancelado e o evento já não existe no Google (%i): solta o id",
    async (st) => {
      montar([agendamento({ status: "canceled", google_event_id: "evt-a" })]);
      vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: st }));
      expect(await upsertEventForAppointment("apt-a", "shop-a")).toEqual({ ok: true });
      expect(linhaA().google_event_id).toBeNull();
    },
  );
  it("cancelado sem evento: não fala com o Google", async () => {
    montar([agendamento({ status: "canceled" })]);
    expect(await upsertEventForAppointment("apt-a", "shop-a")).toEqual({ ok: true });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("reativado depois de cancelado: cria o evento de novo, com a marca do atendimento", async () => {
    montar([agendamento({ status: "canceled", google_event_id: "evt-a" })]);
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "evt-novo" }), { status: 200 }));
    await upsertEventForAppointment("apt-a", "shop-a");
    linhaA().status = "confirmed";
    expect(await upsertEventForAppointment("apt-a", "shop-a")).toMatchObject({ ok: true });
    expect(chamadasGoogle().map(([, m]) => m)).toEqual(["DELETE", "POST"]);
    expect(linhaA().google_event_id).toBe("evt-novo");
    const corpo = JSON.parse(String((vi.mocked(fetch).mock.calls[1]![1] as RequestInit).body));
    expect(corpo).toMatchObject({
      status: "confirmed",
      extendedProperties: {
        private: { brizu_agendamento: "apt-a", brizu_profissional: "prof-123" },
      },
    });
  });
  it("as marcas cabem nos limites do Google, que descarta a chave longa e corta o valor sem avisar", async () => {
    const ID = "11111111-1111-4111-8111-111111111111";
    montar([agendamento({ id: ID, professional_id: ID })]);
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "evt-novo" }), { status: 200 }),
    );
    await upsertEventForAppointment(ID, "shop-a");
    const corpo = JSON.parse(String((vi.mocked(fetch).mock.calls[0]![1] as RequestInit).body));
    const marcas = Object.entries<string>(corpo.extendedProperties.private);
    expect(marcas).toHaveLength(2);
    for (const [chave, valor] of marcas) {
      expect(chave.length).toBeLessThanOrEqual(44);
      expect(valor.length).toBeLessThanOrEqual(1024);
    }
  });
  it("cancelado ENQUANTO o evento nascia: o evento recém-criado é apagado", async () => {
    vi.mocked(fetch)
      .mockImplementationOnce(async () => {
        linhaA().status = "canceled";
        return new Response(JSON.stringify({ id: "evt-novo" }), { status: 200 });
      })
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await upsertEventForAppointment("apt-a", "shop-a")).toEqual({ ok: true });
    expect(chamadasGoogle().map(([, m]) => m)).toEqual(["POST", "DELETE"]);
    expect(linhaA().google_event_id).toBeNull();
  });
  it("reativado ENQUANTO o evento era apagado: cria outro", async () => {
    montar([agendamento({ status: "canceled", google_event_id: "evt-a" })]);
    vi.mocked(fetch)
      .mockImplementationOnce(async () => {
        linhaA().status = "confirmed";
        return new Response(null, { status: 204 });
      })
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "evt-novo" }), { status: 200 }));
    expect(await upsertEventForAppointment("apt-a", "shop-a")).toMatchObject({ ok: true });
    expect(linhaA().google_event_id).toBe("evt-novo");
  });
  it.each(["no_show", "completed"])(
    "%s: mantém o evento que existe e não cria outro",
    async (st) => {
      montar([agendamento({ status: st, google_event_id: "evt-a" })]);
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "evt-a" }), { status: 200 }),
      );
      expect(await upsertEventForAppointment("apt-a", "shop-a")).toMatchObject({ ok: true });
      expect(chamadasGoogle().map(([, m]) => m)).toEqual(["PATCH"]);
      expect(linhaA().google_event_id).toBe("evt-a");

      vi.mocked(fetch).mockClear();
      montar([agendamento({ status: st })]);
      expect(await upsertEventForAppointment("apt-a", "shop-a")).toMatchObject({ ok: true });
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  it("evento sumiu do Google com o atendimento de pé: cria outro, uma vez só", async () => {
    montar([agendamento({ google_event_id: "evt-a" })]);
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "evt-novo" }), { status: 200 }));
    expect(await upsertEventForAppointment("apt-a", "shop-a")).toMatchObject({ ok: true });
    expect(chamadasGoogle().map(([, m]) => m)).toEqual(["PATCH", "POST"]);
    expect(linhaA().google_event_id).toBe("evt-novo");
  });
  it.each([
    ["outra exclusão chegou antes", null],
    ["já reativado, com evento novo", "evt-novo"],
  ])("exclusões ao mesmo tempo (%s): não fica incerta nem mexe no id atual", async (_n, atual) => {
    montar([agendamento({ status: "canceled", google_event_id: "evt-a" })]);
    vi.mocked(fetch).mockImplementationOnce(async () => {
      linhaA().google_event_id = atual;
      return new Response(null, { status: 410 });
    });
    expect(await deleteEventForAppointment("apt-a", "shop-a")).toEqual({ ok: true });
    expect(linhaA().google_event_id).toBe(atual);
  });

  it("id de agendamento de OUTRA loja: não acha, não chama o Google, não grava nada", async () => {
    // só existe o apt-a da loja A; quem chama em nome da loja B não o alcança
    montar([agendamento({ google_event_id: "evt-a" })]);
    expect(await upsertEventForAppointment("apt-a", "shop-b")).toEqual({
      ok: false,
      reason: "appointment_not_found",
    });
    expect(await deleteEventForAppointment("apt-a", "shop-b")).toEqual({
      ok: false,
      reason: "appointment_not_found",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(gravacoes()).toEqual([]);
    expect(linhaA().google_event_id).toBe("evt-a");
  });
  it("loja vazia (chamador fora do tsc): recusa explícita, sem ler nem chamar o Google", async () => {
    montar([agendamento({ google_event_id: "evt-a" })]);
    expect(await upsertEventForAppointment("apt-a", "")).toEqual({
      ok: false,
      reason: "missing_shop",
    });
    expect(await deleteEventForAppointment("apt-a", undefined as unknown as string)).toEqual({
      ok: false,
      reason: "missing_shop",
    });
    expect(estado.sb!.chamadas.filter((c) => c.tabela === "appointments")).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("clicou em Desconectar depois de obter o token: não escreve na Agenda", async () => {
    // a conexão já está DISCONNECTING: o banco recusa registrar o envio
    vi.mocked(iniciarEnvioGoogle).mockResolvedValue(null);
    montar([agendamento({ google_event_id: "evt-1" }), deOutraLoja()]);
    expect(await upsertEventForAppointment("apt-a", "shop-a")).toEqual({
      ok: false,
      reason: "desconectando",
    });
    expect(await deleteEventForAppointment("apt-a", "shop-a")).toEqual({
      ok: false,
      reason: "desconectando",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(linhaA().google_event_id).toBe("evt-1");
  });

  it("conexão mudou durante a criação: apaga o evento da conta antiga, não guarda o ID e a fila tenta de novo", async () => {
    // a gravação atômica confere a conexão e responde que ela mudou
    estado.gravacao = "mudou";
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "evt-antigo" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const erro = await upsertEventForAppointment("apt-a", "shop-a").catch((e: unknown) => e);
    // erro COMUM (não "incerto"): a fila volta para PENDING e tenta de novo
    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(chamadasGoogle()[1]).toEqual([expect.stringContaining("/events/evt-antigo"), "DELETE"]);
    // o servidor não grava o ID por fora da função do banco
    expect(estado.sb!.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(linhaA().google_event_id).toBeNull();
    // a limpeza acontece ANTES de fechar o registro do envio
    expect(vi.mocked(fetch).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(terminarEnvioGoogle).mock.invocationCallOrder[0]!,
    );
  });

  it("outro processo já gravou o evento deste agendamento: apaga o duplicado", async () => {
    estado.gravacao = "ja_tem";
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "evt-duplicado" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await upsertEventForAppointment("apt-a", "shop-a")).toMatchObject({ ok: true });
    // o duplicado não foi gravado por cima (a função atômica não gravou nada)
    expect(linhaA().google_event_id).toBeNull();
    expect(chamadasGoogle()[1]).toEqual([
      expect.stringContaining("/events/evt-duplicado"),
      "DELETE",
    ]);
    expect(vi.mocked(fetch).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(terminarEnvioGoogle).mock.invocationCallOrder[0]!,
    );
  });

  it("duplicado que não deu para apagar: a fila tenta de novo", async () => {
    estado.gravacao = "ja_tem";
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "evt-duplicado" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const erro = await upsertEventForAppointment("apt-a", "shop-a").catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(OutboxDeliveryUncertainError);
  });

  it("cria o evento no Google e grava o ID pela função atômica, com a loja e o profissional DO agendamento", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "g-evt-456" }), { status: 200 }),
    );
    const result = await upsertEventForAppointment("apt-a", "shop-a");
    expect(result).toMatchObject({ ok: true, eventId: "g-evt-456" });
    expect(chamadasGoogle()[0]).toEqual([
      expect.stringContaining("/calendars/primary/events"),
      "POST",
    ]);
    const enviado = JSON.parse(
      String((vi.mocked(fetch).mock.calls[0]![1] as { body: string }).body),
    ) as {
      summary: string;
    };
    expect(enviado.summary).toBe("Corte — Cliente");
    expect(gravacoes()).toEqual([
      {
        nome: "brizu_gravar_evento_google",
        args: expect.objectContaining({
          p_appointment: "apt-a",
          p_shop: "shop-a",
          p_professional: "prof-123",
          p_event_id: "g-evt-456",
        }),
      },
    ]);
    // o ID ficou gravado no agendamento da loja certa (e só nele)
    expect(linhaA().google_event_id).toBe("g-evt-456");
  });

  it("agendamento de OUTRA loja (mesmo id): não lê, não fala com o Google", async () => {
    montar([deOutraLoja()]);
    await expect(upsertEventForAppointment("apt-a", "shop-a")).resolves.toEqual({
      ok: false,
      reason: "appointment_not_found",
    });
    await expect(deleteEventForAppointment("apt-a", "shop-a")).resolves.toEqual({
      ok: false,
      reason: "appointment_not_found",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(linhaB().google_event_id).toBe("evt-da-b");
  });

  it.each([
    { data: null, error: { message: "write unavailable" } },
    { data: "estranho", error: null },
  ])(
    "does not claim Google creation succeeded without a persisted receipt: %j",
    async (failure) => {
      estado.gravacao = failure;
      vi.mocked(fetch).mockResolvedValue(
        new Response(JSON.stringify({ id: "google-created" }), { status: 200 }),
      );
      await expect(upsertEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
        OutboxDeliveryUncertainError,
      );
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it.each([null, {}, { id: "" }])(
    "rejects a successful response without usable Google id: %j",
    async (body) => {
      vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
      await expect(upsertEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
        OutboxDeliveryUncertainError,
      );
      expect(gravacoes()).toEqual([]);
      expect(estado.sb!.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    },
  );

  it("does not retry a transport failure whose Google creation outcome is unknown", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("connection lost after send"));
    await expect(upsertEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
      OutboxDeliveryUncertainError,
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(gravacoes()).toEqual([]);
  });

  it("apagar: limpa o ID só do agendamento da loja e só se ainda for o mesmo evento", async () => {
    montar([
      agendamento({ google_event_id: "google-existing" }),
      deOutraLoja({ google_event_id: "google-existing" }),
    ]);
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }));
    await expect(deleteEventForAppointment("apt-a", "shop-a")).resolves.toEqual({ ok: true });
    expect(chamadasGoogle()).toEqual([
      [expect.stringContaining("/events/google-existing"), "DELETE"],
    ]);
    expect(linhaA().google_event_id).toBeNull();
    expect(linhaB().google_event_id).toBe("google-existing");
  });

  it("keeps deletion uncertain if clearing the Google id cannot be confirmed", async () => {
    montar([agendamento({ google_event_id: "google-existing" }), deOutraLoja()], {
      erros: { "appointments.update": { message: "unavailable" } },
    });
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }));
    await expect(deleteEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
      OutboxDeliveryUncertainError,
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(linhaA().google_event_id).toBe("google-existing");
  });

  it("apagar quando o evento gravado mudou no meio: o antigo saiu, e o novo fica gravado", async () => {
    montar([agendamento({ google_event_id: "google-existing" }), deOutraLoja()]);
    vi.mocked(fetch).mockImplementation(async () => {
      // outro processo gravou um evento novo enquanto o Google apagava o antigo
      linhaA().google_event_id = "google-novo";
      return new Response(null, { status: 204 });
    });
    expect(await deleteEventForAppointment("apt-a", "shop-a")).toEqual({ ok: true });
    expect(linhaA().google_event_id).toBe("google-novo");
  });

  it.each([upsertEventForAppointment, deleteEventForAppointment])(
    "does not contact Google when the scoped appointment query fails",
    async (sync) => {
      montar([agendamento(), deOutraLoja()], {
        erros: { "appointments.select": { message: "unavailable" } },
      });
      await expect(sync("apt-a", "shop-a")).resolves.toEqual({
        ok: false,
        reason: "appointment_read_failed",
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
