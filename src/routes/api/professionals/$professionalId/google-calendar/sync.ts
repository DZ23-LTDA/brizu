/**
 * Contrato GOOGLE_CALENDAR:
 *   POST /api/professionals/:professionalId/google-calendar/sync
 * Sincronização segura para repetição (janela deslizante) — idempotente.
 * Reusa reconcileCalendarEvents + watch do backend existente (§5/§6).
 */
import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

import {
  assertPodeConectarGoogleDoProfissional,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/sync")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPodeConectarGoogleDoProfissional(ctx, params.professionalId);

        return withIdempotency(ctx, request, `gcal:sync:${params.professionalId}`, async () => {
          const gcal = await import("@/lib/quest/google-calendar-api.server");
          const row = await gcal.getCalendarTokenRow(params.professionalId);
          // sem Google conectado / token expirado: transitórios (reconectar e repetir a
          // mesma chave de idempotência tem de sincronizar, não devolver 409 gravado)
          if (!row)
            return {
              status: 409,
              body: { ok: false, error: { code: "NOT_CONFIGURED" } },
              transitoria: true as const,
            };

          // Desconexão em andamento: nada sai para o Google (nem canal novo, nem
          // releitura); transitório, a mesma chave volta a valer se ela for cancelada.
          if (row.state === "DISCONNECTING")
            return {
              status: 409,
              body: { ok: false, error: { code: "DISCONNECTING" } },
              transitoria: true as const,
            };

          try {
            const { reconcileCalendarEvents, watchProfessionalCalendar } =
              await import("@/lib/google/google-calendar.server");
            // Canal primeiro, releitura depois: a troca marca a releitura como
            // pendente e só uma releitura iniciada depois dela a consome — assim
            // nenhum aviso da janela da troca se perde.
            // Só troca o canal se não há canal ou ele vence em menos de 48 h:
            // repetir a sincronização não cria canal novo a cada clique (nem
            // adia sem fim a pendência que a troca grava).
            const venceEm =
              row.gcal_channel_id && row.gcal_expiration
                ? Date.parse(row.gcal_expiration) - Date.now()
                : 0;
            const watch =
              venceEm > 48 * 3600 * 1000
                ? { ok: true as const }
                : await watchProfessionalCalendar(params.professionalId);
            if (!watch.ok)
              return {
                status: 503,
                body: { ok: false, error: { code: "WATCH_UNCONFIRMED" } },
                // falha recuperável: não grava na idempotência (repetir reexecuta)
                transitoria: true as const,
              };
            const reconciled = await reconcileCalendarEvents(params.professionalId);
            // outra releitura desta agenda em andamento (o pedido ficou gravado)
            if (reconciled.adiada)
              return {
                status: 409,
                body: { ok: false, error: { code: "SYNC_IN_PROGRESS" } },
                // não grava: repetir com a mesma chave reavalia
                transitoria: true as const,
              };
            if (!reconciled.ok)
              return {
                status: 503,
                body: { ok: false, error: { code: "SYNC_INCOMPLETE" } },
                // falha recuperável: não grava na idempotência (repetir reexecuta)
                transitoria: true as const,
              };
            // ainda resta releitura (pedido no meio): não marca como sincronizado
            if (reconciled.pendente)
              return {
                status: 409,
                body: { ok: false, error: { code: "SYNC_IN_PROGRESS" } },
                // não grava: repetir com a mesma chave reavalia
                transitoria: true as const,
              };
            // O recibo só confirma a MESMA conexão lida no início: se o profissional
            // reconectou (outra conta) ou está desconectando no meio, a releitura
            // feita com o token antigo não pode marcar a conexão nova como
            // sincronizada (0 linhas = 503 transitório abaixo).
            const conexao = row.refresh_token_enc ?? null;
            const recibo = supabaseAdmin
              .from("professional_calendar_tokens")
              .update({
                last_synced_at: new Date().toISOString(),
                state: "CONNECTED",
                error_message: null,
              })
              .eq("professional_id", params.professionalId)
              .eq("provider", "google")
              .neq("state", "DISCONNECTING");
            const receipt = await (
              conexao === null
                ? recibo.is("refresh_token_enc", null)
                : recibo.eq("refresh_token_enc", conexao)
            )
              .select("professional_id")
              .maybeSingle();
            if (receipt.error || receipt.data?.professional_id !== params.professionalId)
              return {
                status: 503,
                body: { ok: false, error: { code: "SYNC_STATE_UNCONFIRMED" } },
                transitoria: true as const,
              };
            return {
              status: 200,
              body: { ok: true, data: await gcal.getGoogleCalendarStatus(params.professionalId) },
            };
          } catch (e) {
            const msg = e instanceof Error ? e.message : "ERROR";
            if (msg === "TOKEN_EXPIRED")
              return {
                status: 409,
                body: { ok: false, error: { code: "TOKEN_EXPIRED" } },
                transitoria: true as const,
              };
            return {
              status: 503,
              body: { ok: false, error: { code: "SYNC_INCOMPLETE" } },
              // falha recuperável: não grava na idempotência (repetir reexecuta)
              transitoria: true as const,
            };
          }
        });
      }),
    },
  },
});
