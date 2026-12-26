// Botões "Confirmar envio" e "Cancelar" da prévia de WhatsApp da Sofia.
// A tela manda só o nonce da prévia e a loja e a conversa abertas; o usuário vem
// do token (middleware). O banco confere tudo no consumo (uso único).
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const Entrada = z.object({
  nonce: z.string().uuid(),
  shopId: z.string().uuid(),
  threadId: z.string().uuid(),
});

export const confirmarEnvioWhatsappSofia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => Entrada.parse(data))
  .handler(async ({ data, context }) => {
    const { confirmarEnvioSofia } = await import("./sofia-envio-whatsapp.server");
    return confirmarEnvioSofia(
      { shopId: data.shopId, userId: context.userId, threadId: data.threadId },
      data.nonce,
    );
  });

export const cancelarEnvioWhatsappSofia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => Entrada.parse(data))
  .handler(async ({ data, context }) => {
    const { cancelarEnvioSofia } = await import("./sofia-envio-whatsapp.server");
    const cancelada = await cancelarEnvioSofia(
      { shopId: data.shopId, userId: context.userId, threadId: data.threadId },
      data.nonce,
    );
    return { cancelada };
  });
