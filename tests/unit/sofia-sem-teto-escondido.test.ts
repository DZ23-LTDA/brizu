// Nenhum limite corta em silêncio: retorno com mais de 200 lojas, backtest que roda em rodízio, alertas com mais de
// 1.000 retratos e o teto de proteção da leitura, sempre com uma linha acima do que cabia.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/integrations/supabase/types";

import { lerTudoPorId } from "@/lib/comum/leitura-paginada";
import { computeReturnDriftSummary } from "@/lib/sofia/sofia-return-drift.server";
import { evaluateReturnDriftAlerts } from "@/lib/sofia/sofia-return-drift-alerts.server";
import { runReturnDriftBacktest } from "@/lib/sofia/sofia-return-drift-backtest.server";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({ sb: null as unknown, erros: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: m.erros, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const AGORA = "2026-12-15T12:00:00Z";
const n = (i: number) => String(i).padStart(5, "0");
const lista = <T>(quantos: number, linha: (i: number) => T) =>
  Array.from({ length: quantos }, (_, i) => linha(i));
function banco(tabelas: Parameters<typeof makeSupabaseMock>[0]) {
  const sb = makeSupabaseMock(tabelas, { tetoDeLinhas: 1000, gravar: true });
  m.sb = sb;
  return sb;
}
const previsoes = (lojas: number) =>
  lista(lojas, (i) => ({
    id: n(i),
    shop_id: `loja-${n(i)}`,
    customer_id: `c-${n(i)}`,
    predicted_return_date: "2026-12-10",
    return_window_start: "2026-12-05",
    return_window_end: "2026-12-14",
    prediction_confidence: 0.8,
    urgency: "low",
    overdue: false,
    created_at: "2026-11-01T12:00:00Z",
  }));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(AGORA) });
  m.erros.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("retorno e backtest com mais de 200 lojas", () => {
  it("leitura que falha marca o resumo como incompleto, e o backtest não grava foto dele", async () => {
    const sb = makeSupabaseMock(
      {
        sofia_return_predictions: previsoes(1),
        appointments: [],
        sofia_return_drift_snapshots: [],
      },
      { gravar: true, erros: { "appointments.select": { message: "fora" } } },
    );
    m.sb = sb;
    expect((await computeReturnDriftSummary(90)).incompleto).toBe(true);
    expect(await runReturnDriftBacktest(90)).toMatchObject({
      snapshots_created: 0,
      snapshots_failed: 1,
    });
  });

  it("o resumo avalia as 201, não devolve vazio para todas", async () => {
    banco({
      sofia_return_predictions: previsoes(201),
      appointments: lista(201, (i) => ({
        id: n(i),
        shop_id: `loja-${n(i)}`,
        client_id: `c-${n(i)}`,
        starts_at: "2026-12-10T12:00:00Z",
      })),
    });
    const r = await computeReturnDriftSummary(90);
    expect(r.total_predictions).toBe(201);
    expect(r.evaluated_predictions).toBe(201);
  });

  it("backtest: quem ficou de fora entra na rodada seguinte", async () => {
    const sb = banco({
      sofia_return_predictions: previsoes(201),
      appointments: [],
      // a loja 0 tem o retrato mais velho; as outras 200 são de ontem
      sofia_return_drift_snapshots: lista(201, (i) => ({
        id: n(i),
        shop_id: `loja-${n(i)}`,
        computed_at: i === 0 ? "2026-12-01T12:00:00Z" : "2026-12-14T12:00:00Z",
      })),
    });
    const r = await runReturnDriftBacktest(90);
    expect(r).toMatchObject({ shops_processed: 200, shops_deferred: 1 });
    const novos = sb.tabelas.sofia_return_drift_snapshots!.slice(201);
    expect(novos[0]).toMatchObject({ shop_id: "loja-00000" });
  });

  it("backtest: loja que nunca teve retrato vem antes de todas", async () => {
    const sb = banco({
      sofia_return_predictions: previsoes(201),
      appointments: [],
      sofia_return_drift_snapshots: lista(200, (i) => ({
        id: n(i),
        shop_id: `loja-${n(i)}`,
        computed_at: "2026-12-14T12:00:00Z",
      })),
    });
    await runReturnDriftBacktest(90);
    expect(sb.tabelas.sofia_return_drift_snapshots![200]).toMatchObject({ shop_id: "loja-00200" });
  });

  it("backtest: o volume de previsões de uma loja não esconde as outras", async () => {
    const [modelo] = previsoes(1);
    const sb = banco({
      sofia_return_predictions: [
        ...lista(1500, (i) => ({ ...modelo, id: `a${n(i)}`, shop_id: "loja-a" })),
        { ...modelo, id: "b", shop_id: "loja-b" },
        { ...modelo, id: "c", shop_id: "loja-c", created_at: "2026-01-01T12:00:00Z" },
      ],
      appointments: [],
      sofia_return_drift_snapshots: [],
    });
    expect(await runReturnDriftBacktest(90)).toMatchObject({
      status: "computed",
      shops_processed: 2,
      shops_deferred: 0,
    });
    // mil da loja-a; a loja-b, sem ler o resto da loja-a; e a página vazia
    const descobertas = sb.chamadas.filter((c) =>
      c.filtros.some(([op, coluna]) => op === "gt" && coluna === "shop_id"),
    );
    expect(descobertas).toHaveLength(3);
  });
});

describe("alertas com mais de 1.000 retratos", () => {
  it("a loja da linha 1.001 também é avaliada", async () => {
    banco({
      sofia_return_drift_snapshots: lista(1001, (i) => ({
        id: n(i),
        shop_id: `loja-${n(i)}`,
        computed_at: "2026-12-14T12:00:00Z",
        drift_score: 10,
        prediction_accuracy: 80,
        prediction_count: 50,
        overdue_count: 0,
        status: "computed",
      })),
    });
    expect((await evaluateReturnDriftAlerts()).shops_evaluated).toBe(1001);
  });
});

describe("teto de proteção da leitura", () => {
  const montar = () =>
    (m.sb as SupabaseClient<Database>).from("sofia_return_predictions").select("id");

  it("no teto cabe; uma linha acima vira erro e fica registrado", async () => {
    banco({ sofia_return_predictions: previsoes(5) });
    expect((await lerTudoPorId(montar, 5)).data).toHaveLength(5);
    expect(m.erros).not.toHaveBeenCalled();
    const passou = await lerTudoPorId(montar, 4);
    expect(passou.data).toBeNull();
    expect(String(passou.error)).toContain("mais de 4 linhas");
    expect(m.erros).toHaveBeenCalledTimes(1);
  });
});
