/**
 * Guarda de horário antes de agendar (bug 4 do diagnóstico de desemaranho):
 * erro ao ler os bloqueios do Google recusa o horário em vez de dar "livre".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  resposta: { data: [] as unknown[] | null, error: null as { code: string } | null },
  googleAoVivo: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const consulta: Record<string, unknown> = {};
  for (const m of ["select", "eq", "lt", "gt", "abortSignal"]) consulta[m] = () => consulta;
  consulta.limit = async () => estado.resposta;
  return { supabaseAdmin: { from: () => consulta } };
});
vi.mock("@/lib/logger", () => ({
  logger: { warn: estado.warn, error: estado.error, info: vi.fn() },
}));
vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  fetchGoogleBusy: estado.googleAoVivo,
}));

import { assertSlotAvailable } from "@/lib/quest/booking-guard.server";

const INI = "2026-11-27T13:00:00Z";
const FIM = "2026-11-27T14:00:00Z";

describe("assertSlotAvailable", () => {
  beforeEach(() => {
    estado.resposta = { data: [], error: null };
    estado.googleAoVivo.mockReset().mockResolvedValue([]);
    estado.warn.mockReset();
    estado.error.mockReset();
  });

  it("livre quando não há bloqueio nem evento ao vivo", async () => {
    expect(await assertSlotAvailable("p1", INI, FIM)).toEqual({ available: true, reason: "ok" });
  });

  it("erro ao ler os bloqueios recusa o horário (check_failed)", async () => {
    estado.resposta = { data: null, error: { code: "57014" } };
    const r = await assertSlotAvailable("p1", INI, FIM);
    expect(r).toEqual({ available: false, reason: "check_failed" });
    expect(estado.error).toHaveBeenCalled();
    expect(estado.googleAoVivo).not.toHaveBeenCalled();
  });

  it("bloqueio sincronizado ocupa o horário", async () => {
    estado.resposta = {
      data: [{ start_time: INI, end_time: FIM, source: "google" }],
      error: null,
    };
    const r = await assertSlotAvailable("p1", INI, FIM);
    expect(r.available).toBe(false);
    expect(r.reason).toBe("google_busy");
  });

  it("Google ao vivo fora do ar: valem os bloqueios sincronizados, com aviso no log", async () => {
    estado.googleAoVivo.mockRejectedValue(new Error("ECONNRESET"));
    const r = await assertSlotAvailable("p1", INI, FIM);
    expect(r).toEqual({ available: true, reason: "ok" });
    expect(estado.warn).toHaveBeenCalled();
  });

  it("Google ao vivo abortado pelo prazo de quem chama: check_failed, não 'livre'", async () => {
    const controle = new AbortController();
    estado.googleAoVivo.mockImplementation(async () => {
      controle.abort();
      throw new Error("AbortError");
    });
    const r = await assertSlotAvailable("p1", INI, FIM, controle.signal);
    expect(r).toEqual({ available: false, reason: "check_failed" });
  });

  it("janela inválida", async () => {
    expect((await assertSlotAvailable("p1", FIM, INI)).reason).toBe("invalid_window");
  });
});
