/**
 * Contrato META BYOC (§9):
 *   PATCH /api/shops/:shopId/whatsapp/meta
 *   DELETE /api/shops/:shopId/whatsapp/meta
 * Save: campos vazios mantêm valor atual; accessToken/appSecret criptografados
 * at rest (credentials_enc). Delete remove credenciais sem apagar histórico.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  assertShopOwner,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";
import { assertPlanoEmDia } from "@/lib/loja/plano-na-rota.server";

export const Route = createFileRoute("/api/shops/$shopId/whatsapp/meta/")({
  server: {
    handlers: {
      PATCH: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);
        await assertPlanoEmDia(params.shopId);

        const body = await request
          .clone()
          .json()
          .catch(() => null);
        return withIdempotency(ctx, request, `wa:meta:save:${params.shopId}`, async () => {
          const hub = await import("@/lib/atendimento/whatsapp.server");
          const parsed = hub.metaCredentialsSchema.safeParse(body);
          if (!parsed.success) {
            return {
              status: 400,
              body: {
                ok: false,
                error: { code: "INVALID_REQUEST", message: "invalid_meta_credentials" },
              },
            };
          }
          const status = await hub.saveMetaCredentials(params.shopId, parsed.data, ctx.userId);
          return { status: 200, body: { ok: true, data: status } };
        });
      }),
      DELETE: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        return withIdempotency(ctx, request, `wa:meta:remove:${params.shopId}`, async () => {
          const hub = await import("@/lib/atendimento/whatsapp.server");
          const result = await hub.removeMeta(params.shopId, ctx.userId);
          return { status: 200, body: { ok: true, data: result } };
        });
      }),
    },
  },
});
