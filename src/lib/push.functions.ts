/**
 * Server functions para gerenciar inscrições de Web Push e disparar notificações.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { formatDateTimeLocal } from "@/lib/datetime";

const SubscribeSchema = z.object({
  endpoint: z.string().url().max(1024),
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
    const { configDoPush } = await import("@/lib/push.server");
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

const NotifyAppointmentSchema = z.object({
  shopId: z.string().uuid(),
  appointmentId: z.string().uuid(),
  kind: z.enum(["created", "cancelled", "rescheduled"]),
});

/**
 * Dispara push para os membros da loja após criar/remarcar/cancelar agendamento.
 *
 * Segurança: o caller precisa ser membro da loja OU o cliente dono do próprio
 * agendamento. O conteúdo da notificação é montado a partir do registro real no
 * banco (nunca de strings enviadas pelo cliente), evitando injeção de texto
 * arbitrário em notificações de lojas de terceiros.
 */
export const notifyAppointmentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => NotifyAppointmentSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // 1) Agendamento precisa existir na loja informada e ser visível ao caller (RLS).
    const { data: appointment, error: erroLeitura } = await supabase
      .from("appointments")
      .select(
        "id, shop_id, starts_at, client:clients(name, auth_user_id, user_id), service:services(name)",
      )
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();

    // falha de leitura (banco fora, coluna ausente) não é "sem permissão": o
    // chamador pode tentar de novo
    if (erroLeitura) return { ok: false as const, error: "read_failed", repetivel: true };
    if (!appointment) return { ok: false as const, error: "forbidden" };

    // 2) Autorização: membro da loja ou dono do agendamento.
    const { data: isMember } = await supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: userId,
    });

    const client =
      (
        appointment as {
          client?: {
            name?: string | null;
            auth_user_id?: string | null;
            user_id?: string | null;
          } | null;
        }
      ).client ?? null;
    // dono da ficha. Quem só agendou logado (agendado_por, 20261124002330) NÃO
    // dispara aviso à equipe por aqui: nenhum fluxo do cliente chama esta função
    // (só o agendamento rápido da equipe), e liberá-la deixaria quem agendou
    // mandar "cancelado"/"remarcado" falso à loja (achado do Codex, rodada 6).
    // (nulo nunca casa com nulo: sem conta de um lado, não é dono)
    const isOwner = !!userId && (client?.auth_user_id === userId || client?.user_id === userId);

    if (!isMember && !isOwner) {
      return { ok: false as const, error: "forbidden" };
    }

    const service = (appointment as { service?: { name?: string | null } | null }).service ?? null;
    const startsAt = (appointment as { starts_at?: string | null }).starts_at ?? null;

    // teto de avisos por pessoa (a função é chamável direto da web); sem trava
    // por evento, para uma falha passageira poder ser tentada de novo
    const { checkRateLimit } = await import("@/lib/rate-limit.server");
    const porPessoa = await checkRateLimit(`push-notificar:${userId}`, 30, 60);
    if (!porPessoa.allowed)
      return { ok: false as const, error: "limite", sent: 0, failed: 0, repetivel: true };

    const { sendPushToShop } = await import("./push.server");
    const titles: Record<typeof data.kind, string> = {
      created: "🗓️ Novo agendamento",
      cancelled: "❌ Agendamento cancelado",
      rescheduled: "🔄 Agendamento remarcado",
    };
    const bodyParts = [
      client?.name ?? null,
      service?.name ?? null,
      startsAt ? formatDateTimeLocal(startsAt) : null,
    ].filter(Boolean);

    const envio = await sendPushToShop(data.shopId, {
      title: titles[data.kind],
      body: bodyParts.join(" • "),
      tag: `appt-${data.appointmentId}`,
      url: `/admin/agenda`,
      data: { appointmentId: data.appointmentId, kind: data.kind },
    });
    if (!envio.ok) {
      return {
        ok: false as const,
        error: envio.motivo,
        sent: envio.sent,
        failed: envio.failed,
        repetivel: envio.repetivel,
      };
    }
    return { ok: true as const, sent: envio.sent, failed: envio.failed };
  });

const NotifyMessageSchema = z.object({
  shopId: z.string().uuid(),
  fromName: z.string().max(120).optional(),
  preview: z.string().max(240).optional(),
  conversationId: z.string().uuid().optional(),
  humanHandoff: z.boolean().optional(),
});

export const notifyWhatsappFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => NotifyMessageSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: isMember } = await supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: userId,
    });
    if (!isMember) return { ok: false as const, error: "forbidden" };

    // teto de avisos de WhatsApp por pessoa e loja (chamável direto da web)
    const { checkRateLimit } = await import("@/lib/rate-limit.server");
    // o pedido de atendimento humano tem teto próprio: não é cortado pelas
    // mensagens comuns da mesma pessoa
    const limite = await checkRateLimit(
      `${data.humanHandoff ? "push-whatsapp-humano" : "push-whatsapp"}:${data.shopId}:${userId}`,
      20,
      60,
    );
    // teto TOTAL por pessoa e loja (alternar a marcação não dobra o limite)
    const total = await checkRateLimit(`push-whatsapp-total:${data.shopId}:${userId}`, 30, 60);
    if (!limite.allowed || !total.allowed)
      return { ok: false as const, error: "limite", sent: 0, failed: 0, repetivel: true };

    const { sendPushToShop } = await import("./push.server");
    const envio = await sendPushToShop(data.shopId, {
      title: data.humanHandoff
        ? "🙋 Cliente pediu atendimento humano"
        : `💬 ${data.fromName ?? "Nova mensagem"}`,
      body: data.preview ?? "",
      tag: data.conversationId ? `wa-${data.conversationId}` : "wa-msg",
      url: data.conversationId ? `/admin/whatsapp?c=${data.conversationId}` : "/admin/whatsapp",
      requireInteraction: data.humanHandoff === true,
    });
    if (!envio.ok) {
      return {
        ok: false as const,
        error: envio.motivo,
        sent: envio.sent,
        failed: envio.failed,
        repetivel: envio.repetivel,
      };
    }
    return { ok: true as const, sent: envio.sent, failed: envio.failed };
  });
