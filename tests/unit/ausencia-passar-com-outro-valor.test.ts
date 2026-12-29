import { expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = { middleware: () => b, validator: () => b, handler: (h: unknown) => h };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const { resolverHorario } = await import("@/lib/ausencia.functions");

// a lista da ausência resolve vários horários de uma vez e não mostra os dois valores: ela nunca escolhe um sozinha
it("passar para quem cobra ou demora diferente não escolhe o valor e diz onde trocar", async () => {
  const rpc = vi.fn(async () => ({ data: { ok: false, code: "VALOR_DIFERENTE" }, error: null }));
  const chamar = resolverHorario as unknown as (a: unknown) => Promise<string | null>;
  const recusa = await chamar({
    data: { acao: "passar", id: "h1", de: "p1", para: "p2", inicio: "2027-01-10T12:00:00Z" },
    context: { supabase: { rpc } },
  });
  expect(recusa).toBe(
    "Esse profissional atende com outro valor ou outra duração. Mova pela agenda.",
  );
  expect(rpc).toHaveBeenCalledWith("brizu_mover_atendimento", {
    _appointment_id: "h1",
    _professional_id: "p2",
    _starts_at: "2027-01-10T12:00:00Z",
    _profissional_visto: "p1",
    _inicio_visto: "2027-01-10T12:00:00Z",
  });
});
