/**
 * "Vou comparecer" pela conta do cliente (Meus agendamentos). Até aqui só quem
 * abria o link do horário podia confirmar. A decisão (posse, estado do horário,
 * idempotência) está em confirmar-presenca.logica.ts, que os testes exercitam;
 * a confirmação reaproveita a regra única das RPCs do link do horário.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { RespostaDaPresenca } from "@/lib/cliente/confirmar-presenca.logica";

export type { RespostaDaPresenca };

export const confirmarMinhaPresenca = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string }) =>
    z.object({ appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }): Promise<RespostaDaPresenca> => {
    const { confirmarPresenca } = await import("@/lib/cliente/confirmar-presenca.logica");
    const { fontesReaisDaPresenca } = await import("@/lib/cliente/confirmar-presenca.server");
    return confirmarPresenca(
      data.appointmentId,
      context.userId,
      fontesReaisDaPresenca(context.supabase, context.userId),
    );
  });
