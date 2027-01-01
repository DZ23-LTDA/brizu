/**
 * O cliente do banco não estoura quando a gravação falha: devolve `error`. Sem olhar, o resumo dos alertas de retorno
 * se perdia e a rodada saía como calculada.
 */
import { describe, expect, it, vi } from "vitest";

const gravacao = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => {
  const foto = {
    id: "foto-1",
    shop_id: "loja",
    computed_at: new Date().toISOString(),
    drift_score: 0,
    prediction_accuracy: 90,
    prediction_count: 50,
    overdue_count: 0,
    status: "computed",
  };
  const leitura = {
    select: () => leitura,
    gte: () => leitura,
    order: () => leitura,
    limit: async () => ({ data: [foto], error: null }),
    insert: gravacao,
    // a leitura por páginas pede "depois da última": não há próxima
    gt: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }),
  };
  return { supabaseAdmin: { from: () => leitura } };
});

import { evaluateReturnDriftAlerts } from "@/lib/sofia/sofia-return-drift-alerts.server";

describe("resumo dos alertas de retorno", () => {
  it.each([
    [{ error: null }, "computed"],
    [{ error: { code: "x" } }, "partial"],
  ])("gravação %o → %s", async (resposta, situacao) => {
    gravacao.mockResolvedValue(resposta);
    expect((await evaluateReturnDriftAlerts()).status).toBe(situacao);
  });
});
