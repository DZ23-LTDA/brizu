// Botões "Confirmar" e "Cancelar" das prévias de agendar, cancelar e remarcar
// da Sofia (migração 20261124001990). A tela manda só o nonce da prévia e a loja
// e a conversa abertas; a pessoa vem do token (middleware). O banco confere tudo
// no consumo (uso único) e o servidor executa o pedido gravado.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const Entrada = z.object({
  nonce: z.string().uuid(),
  shopId: z.string().uuid(),
  threadId: z.string().uuid(),
});

export const confirmarAcaoSofia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => Entrada.parse(data))
  .handler(async ({ data, context }) => {
    const { executarAcaoSofia } = await import("./sofia-acao-agenda.server");
    return executarAcaoSofia(
      { shopId: data.shopId, userId: context.userId, threadId: data.threadId },
      data.nonce,
      context.supabase,
    );
  });

export const cancelarAcaoSofiaFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => Entrada.parse(data))
  .handler(async ({ data, context }) => {
    const { cancelarAcaoSofia } = await import("./sofia-acao-agenda.server");
    const cancelada = await cancelarAcaoSofia(
      { shopId: data.shopId, userId: context.userId, threadId: data.threadId },
      data.nonce,
    );
    return { cancelada };
  });
