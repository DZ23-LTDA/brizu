import { ehProducao, lerAmbiente } from "@/lib/config/ambiente.server";
import { createServerFn } from "@tanstack/react-start";
import { setCookie } from "@tanstack/react-start/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";

/** Client Supabase autenticado injetado pelo middleware (RLS como o usuário). */
type AuthedSupabase = SupabaseClient<Database>;

export const getMyCalendarStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.unknown().optional().parse(d))
  .handler(async ({ context }) => {
    const professionalId = await resolveMyProfessionalId(context.supabase, context.userId);
    const gcal = await import("@/lib/quest/google-calendar-api.server");
    return gcal.getGoogleCalendarStatus(professionalId);
  });

export const getGoogleAuthUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { professionalId: string; origin: string }) =>
    z
      .object({ professionalId: z.string().uuid().or(z.literal("me")), origin: z.string() })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let professionalId = data.professionalId;
    if (professionalId === "me") {
      professionalId = await resolveMyProfessionalId(context.supabase, context.userId);
    }
    const profissional = await assertPodeConectarGoogleDoProfissional(
      context.supabase,
      context.userId,
      professionalId,
    );
    const { exigirPlanoEmDia } = await import("@/lib/loja/plano-em-dia.server");
    await exigirPlanoEmDia(profissional.shop_id);

    /*
     * A allow-list anterior incluía `data.origin` como primeiro elemento, então
     * `allowedOrigins.includes(new URL(data.origin).origin)` era sempre
     * verdadeiro: o comentário afirmava impedir open redirect e a checagem era
     * código morto, com o `redirect_uri` inteiramente sob controle do chamador.
     * O Google recusaria um `redirect_uri` não registrado, mas a defesa que o
     * código dizia ter não existia — e o `client_id` da DZ23 aparecia na URL de
     * consentimento montada com host de terceiro.
     */
    const appPublico = lerAmbiente("PUBLIC_APP_URL");
    const ALLOWED_ORIGINS = new Set([
      "https://brizu.com.br",
      "https://www.brizu.com.br",
      ...(appPublico ? [appPublico] : []),
      ...(!ehProducao() ? ["http://localhost:3000", "http://localhost:5173"] : []),
    ]);

    let origin: string;
    try {
      origin = new URL(data.origin).origin;
    } catch {
      throw new Error("invalid_origin");
    }
    if (!ALLOWED_ORIGINS.has(origin)) {
      throw new Error("invalid_origin");
    }

    const gcal = await import("@/lib/quest/google-calendar-api.server");
    const state = await gcal.iniciarOAuthGoogle("pro", professionalId, context.userId);
    setCookie(gcal.nomeCookieOAuth(state), state.split(".")[3]!, gcal.oauthStateCookieOptions());
    return { url: gcal.buildAuthorizationUrl(state, origin) };
  });

export const disconnectMyCalendar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.unknown().optional().parse(d))
  .handler(async ({ context }) => {
    const professionalId = await resolveMyProfessionalId(context.supabase, context.userId);
    const gcal = await import("@/lib/quest/google-calendar-api.server");
    try {
      await gcal.disconnectGoogleCalendar(professionalId);
    } catch (e) {
      if (e instanceof gcal.ErroConexaoGoogleMudou) {
        throw new Error(
          "Uma nova conta Google foi conectada enquanto desconectava. Atualize a página para ver a conexão atual.",
        );
      }
      if (e instanceof gcal.ErroRevogacaoGoogle) {
        throw new Error(
          "O Google não confirmou a desconexão agora. Nada foi apagado: tente de novo em alguns minutos.",
        );
      }
      throw e;
    }
    return { ok: true };
  });

async function resolveMyProfessionalId(supabase: AuthedSupabase, userId: string) {
  const { data: professional, error } = await supabase
    .from("professionals")
    .select("id")
    .eq("user_id", userId)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!professional) throw new Error("professional_not_found");
  return professional.id;
}

/**
 * Autoriza o caller a agir sobre o Google Agenda de um profissional: a mesma
 * regra das rotas de API e dos retornos do Google, de uma fonte só
 * (podeConectarGoogleDoProfissional): o próprio profissional ou o dono/admin
 * da loja dele. A leitura passa pelo client com RLS do usuário.
 */
async function assertPodeConectarGoogleDoProfissional(
  supabase: AuthedSupabase,
  userId: string,
  professionalId: string,
) {
  const { podeConectarGoogleDoProfissional } =
    await import("@/lib/google/quem-conecta-google.server");
  const decisao = await podeConectarGoogleDoProfissional(supabase, userId, professionalId);
  if (!decisao.ok) throw new Error("forbidden");
  return decisao.profissional;
}

/**
 * Autoriza o caller sobre um agendamento específico.
 * A consulta usa RLS: se o agendamento não pertencer a uma loja visível ao
 * usuário (ou a ele mesmo como cliente), nada é retornado e a operação é negada.
 */
async function assertCanManageAppointment(
  supabase: AuthedSupabase,
  userId: string,
  appointmentId: string,
): Promise<{ id: string; shop_id: string }> {
  const { data: appointment } = await supabase
    .from("appointments")
    .select("id, shop_id, client:clients(auth_user_id, user_id)")
    .eq("id", appointmentId)
    .maybeSingle();

  if (!appointment) throw new Error("forbidden");

  const client = (
    appointment as {
      client?: { auth_user_id?: string | null; user_id?: string | null } | null;
    }
  ).client;
  const autorizado = appointment as { id: string; shop_id: string };
  if (client?.auth_user_id === userId || client?.user_id === userId) return autorizado;

  const { data: isMember } = await supabase.rpc("is_shop_member", {
    _shop_id: (appointment as { shop_id: string }).shop_id,
    _user_id: userId,
  });
  if (!isMember) throw new Error("forbidden");
  return autorizado;
}

/** Chamadas por conta e por minuto: cada uma escreve no Google do profissional. */
const SINCRONIZACOES_POR_MINUTO = 30;

export const syncAppointmentToGoogle = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string }) =>
    z.object({ appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const apt = await assertCanManageAppointment(
      context.supabase,
      context.userId,
      data.appointmentId,
    );
    // passou do teto: a fila de eventos do atendimento faz o mesmo trabalho em seguida
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const limite = await checkRateLimit(
      `google:sincronizar:conta:${context.userId}`,
      SINCRONIZACOES_POR_MINUTO,
      60,
    );
    if (!limite.allowed) return { ok: false, reason: "limite_por_minuto" };
    const { upsertEventForAppointment } = await import("./google-calendar.server");
    return upsertEventForAppointment(data.appointmentId, apt.shop_id);
  });
