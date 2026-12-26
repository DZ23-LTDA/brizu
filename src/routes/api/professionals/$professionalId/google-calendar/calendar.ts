/**
 * Contrato GOOGLE_CALENDAR:
 *   PATCH /api/professionals/:professionalId/google-calendar/calendar
 * Seleciona o calendário de trabalho (idempotente — exige Idempotency-Key).
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

import {
  assertPodeConectarGoogleDoProfissional,
  badRequest,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/calendar")(
  {
    server: {
      handlers: {
        PATCH: withApiError(async ({ request, params }) => {
          const ctx = await requireApiAuth(request);
          await assertPodeConectarGoogleDoProfissional(ctx, params.professionalId);

          const body = await request
            .clone()
            .json()
            .catch(() => null);
          const parsed = z.object({ calendarId: z.string().min(1).max(512) }).safeParse(body);
          if (!parsed.success) throw badRequest("calendar_id_required");

          return withIdempotency(
            ctx,
            request,
            `gcal:calendar:${params.professionalId}`,
            async () => {
              const gcal = await import("@/lib/quest/google-calendar-api.server");
              const indisponivel = {
                status: 503,
                body: { ok: false, error: { code: "GOOGLE_UNAVAILABLE" } },
                transitoria: true as const,
              };
              // estrito: erro de leitura do banco é indisponibilidade, não "sem Google"
              const row = await gcal
                .getCalendarTokenRow(params.professionalId, { estrito: true })
                .catch(() => "falhou" as const);
              if (row === "falhou") return indisponivel;
              // sem Google conectado ainda: transitório (conectar e repetir a mesma
              // chave de idempotência tem de funcionar, não devolver 409 gravado)
              if (!row)
                return {
                  status: 409,
                  body: { ok: false, error: { code: "NOT_CONFIGURED" } },
                  transitoria: true as const,
                };

              // Valida posse do calendário antes de gravar (evita apontar para
              // calendário de terceiros), na MESMA conexão lida acima (estrito +
              // conexao). Falha ao listar não vira "calendário inválido" (seria um
              // 400 permanente na chave): só reconexão necessária de fato vira 409
              // TOKEN_EXPIRED; configuração, rede, banco ou conexão trocada no meio
              // viram 503. Nenhum dos dois fica gravado: repetir a chave funciona.
              const conexao = row.refresh_token_enc ?? null;
              const listagem = await gcal
                .listGoogleCalendars(params.professionalId, {
                  estrito: true,
                  conexao: conexao ?? undefined,
                })
                .then((lista) => ({ lista }))
                .catch((e: unknown) => ({ falha: e instanceof Error ? e.message : "ERROR" }));
              if ("falha" in listagem) {
                if (listagem.falha !== "TOKEN_EXPIRED") return indisponivel;
                // Um 401 pode vir de uma desconexão em andamento (o token foi
                // revogado no meio): só pede reconexão se a MESMA conexão segue
                // ativa; sumiu, trocou ou está desconectando = 503 transitório.
                const agora = await gcal
                  .getCalendarTokenRow(params.professionalId, { estrito: true })
                  .catch(() => null);
                const mesmaAtiva =
                  agora !== null &&
                  (agora.refresh_token_enc ?? null) === conexao &&
                  agora.state !== "DISCONNECTING";
                if (!mesmaAtiva) return indisponivel;
                return {
                  status: 409,
                  body: { ok: false, error: { code: "TOKEN_EXPIRED" } },
                  transitoria: true as const,
                };
              }
              const calendars = listagem.lista;
              const chosen = calendars.find((c) => c.id === parsed.data.calendarId);
              if (!chosen)
                return { status: 400, body: { ok: false, error: { code: "INVALID_CALENDAR" } } };

              // Só responde 200 com a gravação confirmada, e na MESMA conexão em que
              // o calendário foi validado (reconexão ou desconexão no meio = 0
              // linhas). Erro, RLS ou nenhuma linha não viram sucesso gravado.
              const update = supabaseAdmin
                .from("professional_calendar_tokens")
                .update({
                  calendar_id: chosen.id,
                  calendar_name: chosen.name,
                  updated_at: new Date().toISOString(),
                })
                .eq("professional_id", params.professionalId)
                .eq("provider", "google")
                .neq("state", "DISCONNECTING");
              const gravado = await (
                conexao === null
                  ? update.is("refresh_token_enc", null)
                  : update.eq("refresh_token_enc", conexao)
              )
                .select("professional_id")
                .maybeSingle();
              if (gravado.error || gravado.data?.professional_id !== params.professionalId)
                return {
                  status: 503,
                  body: { ok: false, error: { code: "CALENDAR_NOT_SAVED" } },
                  transitoria: true as const,
                };
              return {
                status: 200,
                body: { ok: true, data: await gcal.getGoogleCalendarStatus(params.professionalId) },
              };
            },
          );
        }),
      },
    },
  },
);
