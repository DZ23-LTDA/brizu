/**
 * Contrato GOOGLE_CALENDAR:
 *   DELETE /api/google-calendar/invites/:inviteId
 * Revoga convite pendente (idempotente — exige Idempotency-Key).
 */
import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  assertPodeConectarGoogleDoProfissional,
  forbidden,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/google-calendar/invites/$inviteId")({
  server: {
    handlers: {
      DELETE: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);

        // Autorização: a mesma regra de quem conecta o Google Agenda do
        // profissional do convite (o próprio profissional ou dono/admin da
        // loja dele), de uma fonte só (assertPodeConectarGoogleDoProfissional).
        const { data: invite } = await supabaseAdmin
          .from("google_connect_invites")
          .select("id, professional_id")
          .eq("id", params.inviteId)
          .maybeSingle();
        if (!invite) throw forbidden();
        await assertPodeConectarGoogleDoProfissional(
          ctx,
          (invite as { professional_id: string }).professional_id,
        );

        return withIdempotency(ctx, request, `gcal:invite-revoke:${params.inviteId}`, async () => {
          const gcal = await import("@/lib/quest/google-calendar-api.server");
          await gcal.revokeGoogleConnectInvite(params.inviteId);
          return { status: 200, body: { ok: true, data: { status: "REVOKED" } } };
        });
      }),
    },
  },
});
