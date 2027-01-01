/**
 * Contrato GOOGLE_CALENDAR:
 *   GET    /api/professionals/:professionalId/google-calendar  → status (sem tokens)
 *   DELETE /api/professionals/:professionalId/google-calendar  → disconnect (idempotente)
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  ApiError,
  apiOk,
  assertPodeConectarGoogleDoProfissional,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPodeConectarGoogleDoProfissional(ctx, params.professionalId);
        const { getGoogleCalendarStatus } = await import("@/lib/quest/google-calendar-api.server");
        return apiOk(await getGoogleCalendarStatus(params.professionalId));
      }),
      DELETE: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPodeConectarGoogleDoProfissional(ctx, params.professionalId);
        return withIdempotency(
          ctx,
          request,
          `gcal:disconnect:${params.professionalId}`,
          async () => {
            const { disconnectGoogleCalendar, ErroRevogacaoGoogle, ErroConexaoGoogleMudou } =
              await import("@/lib/quest/google-calendar-api.server");
            try {
              await disconnectGoogleCalendar(params.professionalId);
            } catch (e) {
              // Lançado (não devolvido) para a resposta de erro não ficar
              // guardada na idempotência: o próximo clique tenta de verdade.
              if (e instanceof ErroRevogacaoGoogle) {
                throw new ApiError(
                  503,
                  "GOOGLE_REVOKE_FAILED",
                  "O Google não confirmou a desconexão agora. Nada foi apagado: tente de novo em alguns minutos.",
                );
              }
              if (e instanceof ErroConexaoGoogleMudou) {
                throw new ApiError(
                  409,
                  "GOOGLE_CONNECTION_CHANGED",
                  "Uma nova conta Google foi conectada enquanto desconectava. Atualize a página para ver a conexão atual.",
                );
              }
              throw e;
            }
            return { status: 200, body: { ok: true, data: { state: "DISCONNECTED" } } };
          },
        );
      }),
    },
  },
});
