/**
 * Contrato EVOLUTION (§10):
 *   POST /api/shops/:shopId/whatsapp/evolution/disconnect
 * Logout da sessão WhatsApp (instância preservada). Idempotente.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  ApiError,
  assertShopOwner,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/whatsapp/evolution/disconnect")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        return withIdempotency(ctx, request, `wa:evo:disconnect:${params.shopId}`, async () => {
          const hub = await import("@/lib/atendimento/whatsapp.server");
          try {
            const status = await hub.disconnectEvolution(params.shopId, ctx.userId);
            return { status: 200, body: { ok: true, data: status } };
          } catch (e) {
            if (e instanceof ApiError) throw e;
            if ((e as Error).message === "NO_INSTANCE") {
              return {
                status: 400,
                body: { ok: false, error: { code: "INVALID_REQUEST", message: "no_instance" } },
              };
            }
            if (
              (e as Error).message.startsWith("EVOLUTION_OPERATION_IN_PROGRESS:") ||
              (e as Error).message === "EVOLUTION_OPERATION_SUPERSEDED"
            ) {
              // transitório: não grava na chave de idempotência (retry depois desconecta)
              return {
                status: 409,
                transitoria: true as const,
                body: {
                  ok: false,
                  error: {
                    code: "OPERATION_IN_PROGRESS",
                    message: "evolution_operation_in_progress",
                  },
                },
              };
            }
            throw e;
          }
        });
      }),
    },
  },
});
