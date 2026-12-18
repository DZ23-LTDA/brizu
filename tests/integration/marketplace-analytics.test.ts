import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): a projeção pública do
 * catálogo é lida pelos filtros reais e a telemetria é gravada de fato em
 * `marketplace_analytics` (o teste confere a linha gravada, não a chamada).
 */
const mocks = vi.hoisted(() => ({
  publico: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  limit: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  get supabase() {
    return mocks.publico;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return mocks.admin;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: mocks.limit,
  getClientIp: () => "fixture",
}));
import {
  recordCompletedBooking,
  recordMarketplaceEvent,
} from "@/lib/infra/marketplace-analytics.server";
import { trackMarketplaceEvent } from "@/lib/infra/marketplace-analytics";

const shopId = "8168d0a4-7279-4359-8454-242311f7d2e3";
const lojaOculta = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";

/** O que foi somado na contagem agregada. */
const passos: unknown[] = [];
function montar(
  catalogo: Array<Record<string, unknown>> = [{ shop_id: shopId }],
  extraPublico: Pick<OpcoesSupabaseMock, "erros"> = {},
  extraAdmin: Pick<OpcoesSupabaseMock, "erros"> = {},
): void {
  mocks.publico = makeSupabaseMock(
    { barber_catalog_profiles_scoped: catalogo },
    { gravar: true, colunas: { barber_catalog_profiles_scoped: ["shop_id"] }, ...extraPublico },
  );
  passos.length = 0;
  mocks.admin = makeSupabaseMock(
    { marketplace_analytics: [] },
    { gravar: true, rpc: { brizu_contar_passo: (a) => void passos.push(a) }, ...extraAdmin },
  );
}
const gravados = () => {
  // nenhuma tabela nova aparece (gravar noutra tabela também é falha)
  expect(Object.keys(mocks.admin!.tabelas)).toEqual(["marketplace_analytics"]);
  return mocks.admin!.tabelas.marketplace_analytics!;
};
const appointmentId = "c213de84-1f5b-4fb8-a48f-5c3206427731";
function request(body: unknown, origin = "http://localhost") {
  return new Request("http://localhost/api/public/marketplace-event", {
    method: "POST",
    headers: { origin },
    body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SUPABASE_URL", "http://localhost");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-only");
  vi.stubEnv("SB_SERVICE_ROLE_KEY", "");
  montar();
  mocks.limit.mockResolvedValue({ allowed: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("marketplace telemetry boundary", () => {
  it("checks the public Barber projection and strips arbitrary metadata/contact fields", async () => {
    await recordMarketplaceEvent(
      request({
        event: "shop_view",
        shopId,
        metadata: { phone: "forbidden", token: "forbidden" },
        source: "forged",
        user_agent: "forged",
      }),
    );
    expect(mocks.publico!.chamadas).toEqual([
      expect.objectContaining({
        tabela: "barber_catalog_profiles_scoped",
        operacao: "select",
        filtros: expect.arrayContaining([["eq", "shop_id", shopId]]),
      }),
    ]);
    expect(gravados()).toEqual([
      { event_type: "shop_view", shop_id: shopId, source: "marketplace", metadata: {} },
    ]);
    // projeção mínima: `colunas` declara só shop_id, então pedir qualquer outra
    // coluna da projeção daria 42703 e nada seria gravado
    // o cliente público só lê; quem grava é o de servidor
    expect(mocks.publico!.chamadas.every((c) => c.operacao === "select")).toBe(true);
  });
  it("does not record a shop outside the public Barber projection", async () => {
    // loja oculta ou de outro produto: as duas ficam fora da projeção pública
    montar([{ shop_id: shopId }]);
    await recordMarketplaceEvent(request({ event: "shop_view", shopId: lojaOculta }));
    expect(mocks.publico!.chamadas[0]?.filtros).toContainEqual(["eq", "shop_id", lojaOculta]);
    expect(gravados()).toEqual([]);
  });
  it("erro ao ler a projeção: não grava nada", async () => {
    montar(undefined, {
      erros: { "barber_catalog_profiles_scoped.select": { message: "unavailable" } },
    });
    await recordMarketplaceEvent(request({ event: "shop_view", shopId }));
    expect(gravados()).toEqual([]);
  });
  it("falha ao gravar a telemetria não quebra a jornada pública", async () => {
    montar(
      undefined,
      {},
      {
        erros: { "marketplace_analytics.insert": { message: "db down" } },
      },
    );
    await expect(
      recordMarketplaceEvent(request({ event: "shop_view", shopId })),
    ).resolves.toBeUndefined();
    await expect(recordCompletedBooking(appointmentId, shopId)).resolves.toBeUndefined();
    // as duas gravações foram tentadas e falharam sem derrubar quem chamou
    expect(
      mocks.admin!.chamadas.map((c) => [
        c.operacao,
        (c.dados as { event_type: string }).event_type,
      ]),
    ).toEqual([
      ["insert", "shop_view"],
      ["insert", "booking_completed"],
    ]);
    expect(gravados()).toEqual([]);
  });
  it.each([
    "booking_started",
    "service_selected",
    "professional_selected",
    "date_selected",
    "time_selected",
  ])("o passo %s só soma na contagem: nenhuma linha por pessoa", async (event) => {
    await recordMarketplaceEvent(request({ event, shopId, metadata: { phone: "x" } }));
    expect(passos).toEqual([{ _shop_id: shopId, _passo: event }]);
    expect(gravados()).toEqual([]);
  });
  it("passo de loja fora da vitrine, ou sem loja, não conta", async () => {
    await recordMarketplaceEvent(request({ event: "booking_started", shopId: lojaOculta }));
    await recordMarketplaceEvent(request({ event: "booking_started" }));
    expect(passos).toEqual([]);
  });
  it("o agendamento concluído também entra na contagem, uma vez", async () => {
    mocks.limit.mockResolvedValueOnce({ allowed: true }).mockResolvedValue({ allowed: false });
    await recordCompletedBooking(appointmentId, shopId);
    await recordCompletedBooking(appointmentId, shopId);
    expect(passos).toEqual([{ _shop_id: shopId, _passo: "booking_completed" }]);
  });
  it("rejects forged completion, cross-origin and oversized payloads before database access", async () => {
    await recordMarketplaceEvent(request({ event: "booking_completed", shopId }));
    await recordMarketplaceEvent(
      request({ event: "shop_view", shopId }, "https://foreign.example"),
    );
    await recordMarketplaceEvent(request({ event: "search", metadata: "x".repeat(1025) }));
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(gravados()).toEqual([]);
    expect(mocks.publico!.chamadas).toEqual([]);
  });
  it("allows a bounded global search but refuses shop events without a shop", async () => {
    await recordMarketplaceEvent(request({ event: "search" }));
    await recordMarketplaceEvent(request({ event: "shop_view" }));
    expect(gravados()).toEqual([
      { event_type: "search", shop_id: null, source: "marketplace", metadata: {} },
    ]);
    // a chave do limite não leva o IP: vai embaralhada com o segredo do servidor
    expect(mocks.limit).toHaveBeenCalledWith(
      expect.stringMatching(/^marketplace-event:[0-9a-f]{32}$/),
      60,
      3600,
    );
    expect(String(mocks.limit.mock.calls[0]![0])).not.toContain("fixture");
  });
  it("fails closed on rate limits and isolates dependency outages", async () => {
    mocks.limit.mockResolvedValueOnce({ allowed: false }).mockRejectedValueOnce(Error("offline"));
    await recordMarketplaceEvent(request({ event: "shop_view", shopId }));
    await expect(
      recordMarketplaceEvent(request({ event: "shop_view", shopId })),
    ).resolves.toBeUndefined();
    expect(gravados()).toEqual([]);
  });
  it("deduplicates trusted booking completion by appointment, including concurrent replays", async () => {
    // Limitador com estado compartilhado: as duas chamadas ENTRAM juntas (uma
    // barreira segura a resposta até as duas chegarem) e só a confirmação
    // atômica do contador decide quem passa — nenhuma ordem fixada no stub.
    // LIMITE deste teste: prova só que a telemetria depende de UMA autorização
    // por agendamento. A atomicidade real da RPC rate_limit_check sob
    // concorrência é provada no banco em tests/sql/rate-limit-concorrencia.sh.
    const usados = new Map<string, number>();
    let chegaram = 0;
    let estourou = false;
    let liberar!: () => void;
    const barreira = new Promise<void>((r) => (liberar = r));
    // prazo curto: se as duas chamadas não estiverem na barreira AO MESMO TEMPO
    // (uma não entra, ou entram em série), o prazo abre em 2 s e marca o
    // estouro — o teste falha com mensagem clara, sem pendurar
    const prazo = setTimeout(() => {
      estourou = true;
      liberar();
    }, 2_000);
    mocks.limit.mockImplementation(async (chave: string, max: number) => {
      if (++chegaram === 2) {
        // as duas chegaram juntas: o prazo mede só a CHEGADA, não o resto do fluxo
        clearTimeout(prazo);
        liberar();
      }
      await barreira;
      const n = (usados.get(chave) ?? 0) + 1; // incremento atômico (síncrono)
      usados.set(chave, n);
      return { allowed: n <= max };
    });
    try {
      await Promise.all([
        recordCompletedBooking(appointmentId, shopId),
        recordCompletedBooking(appointmentId, shopId),
      ]);
    } finally {
      // drena qualquer chamada ainda presa na barreira (ex.: a outra rejeitou)
      liberar();
      clearTimeout(prazo);
    }
    expect(estourou, "as duas chamadas precisam estar no limitador ao mesmo tempo").toBe(false);
    expect(chegaram, "as duas chamadas precisam entrar no limitador").toBe(2);
    expect(mocks.limit).toHaveBeenCalledWith(`marketplace-booking:${appointmentId}`, 1, 86400);
    expect(gravados()).toEqual([
      { event_type: "booking_completed", shop_id: shopId, source: "booking_wizard", metadata: {} },
    ]);
  });
  it("skips telemetry without private credentials", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    await recordMarketplaceEvent(request({ event: "search" }));
    await recordCompletedBooking(appointmentId, shopId);
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(gravados()).toEqual([]);
  });
  it("client uses the same-origin route with no arbitrary data or completion assertion", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    await trackMarketplaceEvent({ event: "shop_view", shopId, metadata: { phone: "discard" } });
    await trackMarketplaceEvent({ event: "booking_completed", shopId });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/public/marketplace-event");
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toEqual({ event: "shop_view", shopId });
  });
});
