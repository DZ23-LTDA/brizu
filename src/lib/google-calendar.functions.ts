import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createServerFn } from "@tanstack/react-start";
import { setCookie } from "@tanstack/react-start/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";

/** Client Supabase autenticado injetado pelo middleware (RLS como o usuário). */
type AuthedSupabase = SupabaseClient<Database>;

export const getCalendarSyncStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: { professionalId: string }) =>
    z.object({ professionalId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertCanManageProfessional(context.supabase, context.userId, data.professionalId);
    const gcal = await import("@/lib/quest/google-calendar-api.server");
    return gcal.getGoogleCalendarStatus(data.professionalId);
  });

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
    await assertCanManageProfessional(context.supabase, context.userId, professionalId);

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
      ...(process.env.NODE_ENV !== "production"
        ? ["http://localhost:3000", "http://localhost:5173"]
        : []),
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
    const state = await gcal.iniciarOAuthGoogle("pro", professionalId);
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
 * Autoriza o caller a agir sobre a agenda de um profissional.
 * Aceita: o próprio profissional (professionals.user_id) ou um membro da loja
 * à qual o profissional pertence. A leitura passa pelo client com RLS do usuário,
 * então lojas de terceiros simplesmente não retornam linha.
 */
async function assertCanManageProfessional(
  supabase: AuthedSupabase,
  userId: string,
  professionalId: string,
) {
  const { data: professional } = await supabase
    .from("professionals")
    .select("id, shop_id, user_id")
    .eq("id", professionalId)
    .maybeSingle();

  if (!professional) throw new Error("forbidden");
  if (professional.user_id === userId) return professional;

  const { data: isMember } = await supabase.rpc("is_shop_member", {
    _shop_id: professional.shop_id,
    _user_id: userId,
  });
  if (!isMember) throw new Error("forbidden");
  return professional;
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

export const startCalendarWatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { professionalId: string }) =>
    z.object({ professionalId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertCanManageProfessional(context.supabase, context.userId, data.professionalId);
    const { watchProfessionalCalendar } = await import("./google-calendar.server");
    return watchProfessionalCalendar(data.professionalId);
  });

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
    const { upsertEventForAppointment } = await import("./google-calendar.server");
    return upsertEventForAppointment(data.appointmentId, apt.shop_id);
  });

export const unsyncAppointmentFromGoogle = createServerFn({ method: "POST" })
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
    const { deleteEventForAppointment } = await import("./google-calendar.server");
    return deleteEventForAppointment(data.appointmentId, apt.shop_id);
  });
