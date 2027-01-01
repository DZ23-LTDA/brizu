/**
 * Vigia das rotinas: resposta 200 com a falha dentro do corpo não é "terminou bem". Critério: há um contador só de
 * falha, ou havia trabalho e nada saiu. Um item ruim no meio dos que saíram não é fila parada.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const sofia = vi.hoisted(() => vi.fn());
const backtest = vi.hoisted(() => vi.fn());
const alertas = vi.hoisted(() => vi.fn());
const google = vi.hoisted(() => vi.fn());
const consulta = vi.hoisted(() => vi.fn());
const inserir = vi.hoisted(() => vi.fn());
const avisos = vi.hoisted(() => vi.fn());
const resgates = vi.hoisted(() => vi.fn());

vi.mock("@/integrations/supabase/client.server", () => {
  const cadeia = (tabela: string) => {
    const c: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown) => Promise.resolve(consulta(tabela)).then(ok),
    };
    for (const m of ["select", "eq", "gte", "lte", "in"]) c[m] = () => c;
    c.insert = (linha: unknown) => Promise.resolve(inserir(linha));
    return c;
  };
  return { supabaseAdmin: { rpc, from: cadeia } };
});
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  getClientIp: () => "1.1.1.1",
  tooManyRequests: () => new Response("", { status: 429 }),
}));
vi.mock("@/lib/seguranca/assinatura.server", () => ({ conferirSegredoDoPedido: () => "ok" }));
vi.mock("@/lib/sofia/sofia-dispatch-outbox.server", () => ({
  processSofiaDispatchOutbox: sofia,
  createSupabaseSofiaDispatchOutboxStore: () => ({}),
}));
vi.mock("@/lib/sofia/sofia-return-drift-backtest.server", () => ({
  runReturnDriftBacktest: backtest,
}));
vi.mock("@/lib/sofia/sofia-return-drift-alerts.server", () => ({
  evaluateReturnDriftAlerts: alertas,
}));
vi.mock("@/lib/avisos/avisos-por-email.server", () => ({ enviarAvisosPendentes: avisos }));
vi.mock("@/lib/conta/resgate.server", () => ({ cuidarDosResgates: resgates }));
vi.mock("@/lib/realtime/outbox-consumer.server", () => ({
  processOutboxBatch: async () => 0,
  getOutboxStats: async () => ({}),
}));
vi.mock("@/lib/realtime/channel-handlers.server", () => ({}));
vi.mock("@/lib/google/google-calendar.server", () => ({ renovarCanaisDoGoogle: google }));

import { nadaSaiu } from "@/lib/infra/rotina-vigiada.server";
import { Route as avisosDaFila } from "@/routes/api/cron/outbox-process";
import { Route as agenda } from "@/routes/api/public/hooks/google-agenda-renovar";
import { Route as insights } from "@/routes/api/public/hooks/sofia-auto-insights";
import { Route as fila } from "@/routes/api/public/hooks/sofia-outbox";
import { Route as drift } from "@/routes/api/public/hooks/sofia-return-drift-alerts";
import { Route as semanal } from "@/routes/api/public/hooks/sofia-return-drift-backtest";

const registrou = async (rota: { options: unknown }) => {
  rpc.mockClear();
  const { POST } = (
    rota.options as {
      server: { handlers: { POST: (c: { request: Request }) => Promise<Response> } };
    }
  ).server.handlers;
  const resposta = await POST({ request: new Request("http://localhost/h", { method: "POST" }) });
  expect(resposta.status).toBe(200);
  return rpc.mock.calls.some((c) => c[0] === "brizu_rotina_ok");
};

beforeEach(() => {
  inserir.mockReset().mockReturnValue({ error: null });
  rpc.mockReset().mockResolvedValue({ data: true, error: null });
});

describe("nada saiu", () => {
  it.each([
    [null, true],
    [undefined, true],
    [{ enviados: 0, depois: 1 }, true],
    [{ enviados: 3, depois: 1 }, false],
    [{ enviados: 0, depois: 0 }, false],
  ])("%o → %s", (resumo, esperado) => {
    expect(nadaSaiu(resumo)).toBe(esperado);
  });
});

describe("falha por dentro com resposta 200", () => {
  it.each([
    ["fila da Sofia sem nenhum sucesso", fila, sofia, { claimed: 3, succeeded: 0 }, false],
    ["fila da Sofia andando", fila, sofia, { claimed: 3, succeeded: 2, retry: 1 }, true],
    ["fila da Sofia vazia", fila, sofia, { claimed: 0, succeeded: 0 }, true],
    ["conferência semanal com loja que falhou", semanal, backtest, { snapshots_failed: 1 }, false],
    [
      "conferência semanal com uma loja que falhou entre outras",
      semanal,
      backtest,
      { snapshots_failed: 1, snapshots_created: 3 },
      true,
    ],
    ["conferência semanal inteira", semanal, backtest, { snapshots_failed: 0 }, true],
    ["alertas pela metade", drift, alertas, { status: "partial", alerts: [] }, false],
    ["alertas calculados", drift, alertas, { status: "computed", alerts: [] }, true],
    [
      "agenda: todas as conexões falharam",
      agenda,
      google,
      { falhas: 2, renovados: 0, relidos: 0 },
      false,
    ],
    ["agenda: uma de várias falhou", agenda, google, { falhas: 1, renovados: 4, relidos: 0 }, true],
  ])("%s", async (_caso, rota, trabalho, corpo, esperado) => {
    trabalho.mockReset().mockResolvedValue(corpo);
    expect(await registrou(rota)).toBe(esperado);
  });

  it.each(["client_intelligence", "appointments", "sofia_actions"])(
    "sugestões da Sofia: leitura de %s que falha não vira agenda vazia nem sucesso",
    async (quebrada) => {
      consulta.mockReset().mockImplementation((tabela: string) => {
        if (tabela === quebrada) return { data: null, error: { code: "x" } };
        if (tabela === "shops") return { data: [{ id: "s", timezone: "America/Sao_Paulo" }] };
        return { data: [] };
      });
      expect(await registrou(insights)).toBe(false);
    },
  );

  const semSaida = { mensagens: 0, links: 0, falhas: 0 };
  const parado = { enviados: 0, desistidos: 0, depois: 2 };
  const andando = { enviados: 2, desistidos: 0, depois: 1 };
  it.each([
    ["avisos parados", parado, semSaida, false],
    ["avisos andando com um que ficou", andando, semSaida, true],
    ["resgate sem nada que saia", andando, { ...semSaida, falhas: 1 }, false],
    [
      "resgate com um que falhou entre outros",
      andando,
      { mensagens: 1, links: 0, falhas: 1 },
      true,
    ],
    ["o resgate estourou", andando, null, false],
  ])("fila de avisos: %s", async (_caso, dosAvisos, dosResgates, esperado) => {
    avisos.mockReset().mockResolvedValue(dosAvisos);
    resgates.mockReset().mockImplementation(async () => {
      if (!dosResgates) throw new Error("x");
      return dosResgates;
    });
    expect(await registrou(avisosDaFila)).toBe(esperado);
  });

  it("sugestões da Sofia: uma que não grava entre outras que gravam não atrasa a rotina", async () => {
    consulta.mockReset().mockImplementation((tabela: string) =>
      tabela === "shops"
        ? {
            data: [
              { id: "a", timezone: "America/Sao_Paulo" },
              { id: "b", timezone: "America/Sao_Paulo" },
            ],
          }
        : { data: [] },
    );
    inserir.mockReturnValueOnce({ error: { code: "x" } });
    expect(await registrou(insights)).toBe(true);
    inserir.mockReturnValue({ error: { code: "x" } });
    expect(await registrou(insights)).toBe(false);
  });
});
