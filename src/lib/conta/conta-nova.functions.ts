import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Horarios } from "@/lib/conta/conta-nova.server";
import type { Entrada } from "@/lib/conta/entrada-whatsapp.server";

type Pedido =
  | { ok: true; horarios: Horarios }
  | { ok: false; error: string; code?: "CAPTCHA_REQUIRED" | "CAPTCHA_UNAVAILABLE" };

const sessaoDe = (claims: unknown) => {
  const id = (claims as { session_id?: unknown } | undefined)?.session_id;
  return typeof id === "string" ? id : "";
};
const SEM_SESSAO = { ok: false, error: "Entre de novo pelo WhatsApp e volte aqui." } as const;

/** Manda o código ao número da conta aberta. O número vem do banco, nunca da tela. */
export const pedirCodigoDaContaNova = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ turnstileToken: z.string().max(2048).optional() }).parse(d))
  .handler(async ({ data, context }): Promise<Pedido> => {
    const sessao = sessaoDe(context.claims);
    if (!sessao) return SEM_SESSAO;
    const { conferirContaNova } = await import("@/lib/conta/conta-nova.server");
    const pode = await conferirContaNova(context.userId, sessao);
    if (!pode.ok) return pode;
    const { enviarCodigoDoWhatsapp } = await import("@/lib/conta/codigo-do-whatsapp.server");
    const envio = await enviarCodigoDoWhatsapp(pode.telefone, data.turnstileToken);
    if (envio.ok) return { ok: true, horarios: pode.horarios };
    return { ok: false, error: envio.error ?? "Falha ao enviar código.", code: envio.code };
  });

export const comecarContaNova = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        code: z.string().regex(/^\d{6}$/),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<Entrada> => {
    const sessao = sessaoDe(context.claims);
    if (!sessao) return SEM_SESSAO;
    const { comecar } = await import("@/lib/conta/conta-nova.server");
    return comecar(context.userId, sessao, data.code);
  });
