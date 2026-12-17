/**
 * Contrato WHATSAPP HUB (§8):
 *   GET /api/shops/:shopId/whatsapp
 * Status unificado META|EVOLUTION. Nunca expõe token/secret — apenas metadata
 * {configured,last4,updatedAt} calculada no backend.
 */
import { createFileRoute } from "@tanstack/react-router";
import { apiOk, assertShopMember, requireApiAuth, withApiError } from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/whatsapp/")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopMember(ctx, params.shopId);

        const hub = await import("@/lib/atendimento/whatsapp.server");
        return apiOk(await hub.getHubStatus(params.shopId));
      }),
    },
  },
});
