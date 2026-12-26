/**
 * Guarda de horário antes de agendar (bug 4 do diagnóstico de desemaranho):
 * erro ao ler os bloqueios do Google recusa o horário em vez de dar "livre".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  googleAoVivo: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { warn: estado.warn, error: estado.error, info: vi.fn() },
}));
vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  fetchGoogleBusy: estado.googleAoVivo,
}));

import { assertSlotAvailable } from "@/lib/quest/booking-guard.server";
import { makeSupabaseMock } from "../setup/supabase-mock";

const INI = "2026-11-27T13:00:00Z";
const FIM = "2026-11-27T14:00:00Z";
type Bloco = { professional_id: string; start_time: string; end_time: string; source: string };
// mock único em modo estrito: os bloqueios são achados pelos filtros reais
// (profissional e sobreposição de janela), não por uma resposta fixa
const comBlocos = (blocos: Bloco[], erros?: Record<string, { message: string; code?: string }>) => {
  estado.sb = makeSupabaseMock({ calendar_busy_blocks: blocos }, { gravar: true, erros });
};

describe("assertSlotAvailable", () => {
  beforeEach(() => {
    comBlocos([]);
    estado.googleAoVivo.mockReset().mockResolvedValue([]);
    estado.warn.mockReset();
    estado.error.mockReset();
  });

  it("livre quando não há bloqueio nem evento ao vivo", async () => {
    expect(await assertSlotAvailable("p1", INI, FIM)).toEqual({ available: true, reason: "ok" });
  });

  it("erro ao ler os bloqueios recusa o horário (check_failed)", async () => {
    comBlocos([], {
      "calendar_busy_blocks.select": { message: "canceling statement", code: "57014" },
    });
    const r = await assertSlotAvailable("p1", INI, FIM);
    expect(r).toEqual({ available: false, reason: "check_failed" });
    expect(estado.error).toHaveBeenCalled();
    expect(estado.googleAoVivo).not.toHaveBeenCalled();
  });

  it("bloqueio sincronizado ocupa o horário", async () => {
    // bloqueio que cobre só a segunda metade do horário pedido
    comBlocos([
      {
        professional_id: "p1",
        start_time: "2026-11-27T13:30:00Z",
        end_time: FIM,
        source: "google",
      },
    ]);
    const r = await assertSlotAvailable("p1", INI, FIM);
    expect(r).toEqual({
      available: false,
      reason: "google_busy",
      conflict: { start: "2026-11-27T13:30:00Z", end: FIM, source: "google" },
    });
    expect(estado.googleAoVivo).not.toHaveBeenCalled();
  });

  it("bloqueio de OUTRO profissional ou que só encosta na janela não ocupa", async () => {
    comBlocos([
      { professional_id: "p2", start_time: INI, end_time: FIM, source: "google" },
      // termina exatamente no início / começa exatamente no fim: não sobrepõe
      {
        professional_id: "p1",
        start_time: "2026-11-27T12:00:00Z",
        end_time: INI,
        source: "google",
      },
      {
        professional_id: "p1",
        start_time: FIM,
        end_time: "2026-11-27T15:00:00Z",
        source: "google",
      },
    ]);
    expect(await assertSlotAvailable("p1", INI, FIM)).toEqual({ available: true, reason: "ok" });
    expect(estado.googleAoVivo.mock.calls[0]?.slice(0, 3)).toEqual(["p1", INI, FIM]);
  });

  it("evento ao vivo do Google sobre o horário ocupa", async () => {
    estado.googleAoVivo.mockResolvedValue([
      { start: "2026-11-27T13:45:00Z", end: "2026-11-27T14:30:00Z", source: "GOOGLE" },
    ]);
    const r = await assertSlotAvailable("p1", INI, FIM);
    expect(r.reason).toBe("google_busy");
    expect(r.conflict?.start).toBe("2026-11-27T13:45:00Z");
  });

  it("prazo de quem chama já esgotado: a leitura dos bloqueios falha e o horário é recusado", async () => {
    const controle = new AbortController();
    controle.abort();
    const r = await assertSlotAvailable("p1", INI, FIM, controle.signal);
    expect(r).toEqual({ available: false, reason: "check_failed" });
    expect(estado.googleAoVivo).not.toHaveBeenCalled();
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
