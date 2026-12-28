import { expect, it, vi } from "vitest";

/*
 * Quem está com a versão anterior aberta ainda chama notifyAppointmentFn depois do agendamento
 * rápido. Quem avisa a equipe agora é a fila: a chamada responde bem e não manda nada em dobro.
 */
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = { middleware: () => b, validator: () => b, handler: (h: unknown) => h };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/push.server", () => {
  throw new Error("a chamada antiga não pode chegar ao envio");
});

it("a chamada da aba antiga responde ok e não envia push", async () => {
  const { notifyAppointmentFn } = await import("@/lib/infra/push.functions");
  const chamar = notifyAppointmentFn as unknown as (a: unknown) => Promise<unknown>;
  const data = { shopId: "loja", appointmentId: "horario", kind: "created" };
  await expect(chamar({ data, context: {} })).resolves.toEqual({ ok: true, sent: 0, failed: 0 });
});
