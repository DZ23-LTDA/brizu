/**
 * Server functions para gerenciar inscrições de Web Push e disparar notificações.
 */
import { enderecoDePushAceito } from "@/lib/infra/push-endereco";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const SubscribeSchema = z.object({
  endpoint: z.string().max(1024).refine(enderecoDePushAceito, "endereço de push não aceito"),
  p256dh: z.string().min(1).max(256),
  auth: z.string().min(1).max(256),
  userAgent: z.string().max(512).optional(),
  shopId: z.string().uuid().optional(),
  assumir: z.boolean().optional(),
});

/**
 * O push está pronto NESTE servidor? Só se as duas chaves VAPID existem; a
 * pública vai para o navegador (não é segredo), a privada nunca sai daqui. O
 * botão de notificações só aparece funcional com isso (experiência de app).
 */
export const pushConfigFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    // a validação usa o crypto do Node: fica no arquivo só de servidor
    const { configDoPush } = await import("@/lib/infra/push.server");
    // push nativo: a rota de gravação do token responde 503 até existir a troca
    // atômica de dono no banco e o envio FCM/APNs; o app não oferece o botão
    return { ...configDoPush(), nativo: false };
  });

/** Registra/atualiza a inscrição de push do dispositivo atual. */
export const subscribePushFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => SubscribeSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Se shopId vier, valida membership.
    if (data.shopId) {
      const { data: isMember } = await supabase.rpc("is_shop_member", {
        _shop_id: data.shopId,
        _user_id: userId,
      });
      if (!isMember) {
        return { ok: false as const, error: "forbidden" };
      }
    }

    // o lembrete diz data, hora e estabelecimento: não vai a quem pode ter herdado o número
    const { sessaoVeDesde } = await import("@/lib/conta/aparelho-a-confirmar.server");
    if ((await sessaoVeDesde(supabase)) !== null) {
      return { ok: false as const, error: "aparelho_a_confirmar" };
    }

    const { gravarInscricaoDoAparelho } = await import("./push.server");
    return gravarInscricaoDoAparelho(userId, data);
  });

const UnsubscribeSchema = z.object({
  endpoint: z.string().url().max(1024),
  p256dh: z.string().min(1).max(256),
  auth: z.string().min(1).max(256),
});

/** Remove a inscrição deste aparelho (também a de quem usou o aparelho antes). */
export const unsubscribePushFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => UnsubscribeSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { removerInscricaoDoAparelho } = await import("./push.server");
    return removerInscricaoDoAparelho(context.userId, data);
  });

/**
 * Só para quem está com a versão anterior aberta: o agendamento rápido dela ainda chama esta função
 * depois de marcar. Quem avisa a equipe é a fila (push-da-equipe.server.ts); aqui nada é enviado.
 */
export const notifyAppointmentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async () => ({ ok: true as const, sent: 0, failed: 0 }));
