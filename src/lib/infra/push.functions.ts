/**
 * Server functions para gerenciar inscrições de Web Push e disparar notificações.
 */
import { linkParaATelaDaLoja, telaDoHorario } from "@/lib/loja/link-para-a-tela";
import { corpoDoPush, TITULO_DO_PUSH_DA_EQUIPE } from "@/lib/infra/titulos-de-push";
import { enderecoDePushAceito } from "@/lib/infra/push-endereco";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { formatDateTimeLocal } from "@/lib/comum/datetime";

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

const NotifyAppointmentSchema = z.object({
  shopId: z.string().uuid(),
  appointmentId: z.string().uuid(),
  kind: z.enum(["created", "cancelled", "rescheduled"]),
});

/**
 * Dispara push para os membros da loja após criar/remarcar/cancelar agendamento.
 *
 * Segurança: só quem é da equipe da loja, incluído o profissional. O tipo do aviso vem de
 * quem chama: o cliente dono do agendamento avisava à equipe um "cancelado" que não
 * aconteceu (R64, V23), e nenhum fluxo do cliente chama esta função. Da equipe também só
 * sai "cancelado" se o agendamento está cancelado.
 * O conteúdo é montado a partir do registro real no banco (nunca de texto enviado por
 * quem chama).
 */
export const notifyAppointmentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => NotifyAppointmentSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // 1) Agendamento precisa existir na loja informada e ser visível ao caller (RLS).
    const { data: appointment, error: erroLeitura } = await supabase
      .from("appointments")
      .select("id, shop_id, status, starts_at, client:clients(name), service:services(name)")
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();

    // falha de leitura (banco fora, coluna ausente) não é "sem permissão": o
    // chamador pode tentar de novo
    if (erroLeitura) return { ok: false as const, error: "read_failed", repetivel: true };
    if (!appointment) return { ok: false as const, error: "forbidden" };

    // 2) Autorização: só a equipe da loja.
    const { data: isMember } = await supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: userId,
    });

    if (isMember !== true) return { ok: false as const, error: "forbidden" };
    if ((data.kind === "cancelled") !== (appointment.status === "canceled"))
      return { ok: false as const, error: "situacao_diferente" };

    const client = (appointment as { client?: { name?: string | null } | null }).client ?? null;
    const service = (appointment as { service?: { name?: string | null } | null }).service ?? null;
    const startsAt = (appointment as { starts_at?: string | null }).starts_at ?? null;

    // teto de avisos por pessoa (a função é chamável direto da web); sem trava
    // por evento, para uma falha passageira poder ser tentada de novo
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const porPessoa = await checkRateLimit(`push-notificar:${userId}`, 30, 60);
    if (!porPessoa.allowed)
      return { ok: false as const, error: "limite", sent: 0, failed: 0, repetivel: true };

    // a equipe lê a hora da loja
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: loja, error: erroLoja } = await supabaseAdmin
      .from("shops")
      .select("timezone")
      .eq("id", data.shopId)
      .maybeSingle();
    if (erroLoja || !loja) return { ok: false as const, error: "read_failed", repetivel: true };

    const { sendPushToShop } = await import("./push.server");
    const corpo = corpoDoPush([
      client?.name,
      service?.name,
      startsAt ? formatDateTimeLocal(startsAt, loja.timezone) : null,
    ]);

    const envio = await sendPushToShop(data.shopId, {
      title: TITULO_DO_PUSH_DA_EQUIPE[data.kind],
      body: corpo,
      tag: `appt-${data.appointmentId}`,
      url: linkParaATelaDaLoja(
        data.shopId,
        startsAt ? telaDoHorario(data.appointmentId, startsAt) : "agenda",
      ),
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
