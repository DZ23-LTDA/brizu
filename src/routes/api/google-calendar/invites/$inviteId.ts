/**
 * Contrato GOOGLE_CALENDAR:
 *   DELETE /api/google-calendar/invites/:inviteId
 * Revoga convite pendente (idempotente — exige Idempotency-Key).
 */
import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  forbidden,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/google-calendar/invites/$inviteId")({
  server: {
    handlers: {
      DELETE: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);

        // Autorização: o convite precisa pertencer a uma loja da qual o
        // usuário é membro (tenant isolation).
        const { data: invite } = await supabaseAdmin
          .from("google_connect_invites")
          .select("id, shop_id")
          .eq("id", params.inviteId)
          .maybeSingle();
        if (!invite) throw forbidden();
        const { data: isMember } = await ctx.supabase.rpc("is_shop_member", {
          _shop_id: (invite as { shop_id: string }).shop_id,
          _user_id: ctx.userId,
        });
        if (!isMember) throw forbidden();

        return withIdempotency(ctx, request, `gcal:invite-revoke:${params.inviteId}`, async () => {
          const gcal = await import("@/lib/quest/google-calendar-api.server");
          await gcal.revokeGoogleConnectInvite(params.inviteId);
          return { status: 200, body: { ok: true, data: { status: "REVOKED" } } };
        });
      }),
    },
  },
});
