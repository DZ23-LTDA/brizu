/**
 * Contrato EVOLUTION (§10–§11):
 *   POST /api/shops/:shopId/whatsapp/evolution    (criar; 1 instância/tenant)
 *   DELETE /api/shops/:shopId/whatsapp/evolution  (excluir; histórico fica)
 * instance_name derivado do shop_id no servidor — nunca aceito do browser.
 * API key mestre da Evolution permanece server-side.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  assertShopOwner,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";
import { assertPlanoEmDia } from "@/lib/loja/plano-na-rota.server";

// 503 de configuração ausente é TRANSITÓRIO: depois de configurar a Evolution, o
// retry com a mesma chave de idempotência tem de criar a instância (não repetir 503)
function evolutionNotConfigured(): { status: number; body: unknown; transitoria: true } {
  return {
    status: 503,
    transitoria: true,
    body: { ok: false, error: { code: "NOT_CONFIGURED", message: "evolution_env_missing" } },
  };
}

// 409 de operação concorrente é TRANSITÓRIO: não é gravado na chave de
// idempotência (senão todo retry com a mesma chave receberia 409 para sempre,
// mesmo depois de a outra operação terminar)
function evolutionOperationConflict(
  error: unknown,
): { status: number; body: unknown; transitoria: true } | null {
  const message = error instanceof Error ? error.message : "";
  if (
    !message.startsWith("EVOLUTION_OPERATION_IN_PROGRESS:") &&
    message !== "EVOLUTION_OPERATION_SUPERSEDED"
  ) {
    return null;
  }
  return {
    status: 409,
    transitoria: true,
    body: {
      ok: false,
      error: {
        code: "OPERATION_IN_PROGRESS",
        message: "evolution_operation_in_progress",
      },
    },
  };
}

export const Route = createFileRoute("/api/shops/$shopId/whatsapp/evolution/")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);
        await assertPlanoEmDia(params.shopId);

        return withIdempotency(ctx, request, `wa:evo:create:${params.shopId}`, async () => {
          const { evolutionConfigurada } = await import("@/lib/atendimento/evolution.server");
          if (!evolutionConfigurada()) {
            return evolutionNotConfigured();
          }
          const hub = await import("@/lib/atendimento/whatsapp.server");
          try {
            const status = await hub.createEvolutionInstance(params.shopId, ctx.userId);
            return { status: 200, body: { ok: true, data: status } };
          } catch (e) {
            if ((e as Error).message === "SHOP_NOT_FOUND") {
              return {
                status: 404,
                body: { ok: false, error: { code: "NOT_FOUND", message: "shop_not_found" } },
              };
            }
            const conflict = evolutionOperationConflict(e);
            if (conflict) return conflict;
            throw e;
          }
        });
      }),
      DELETE: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        return withIdempotency(ctx, request, `wa:evo:delete:${params.shopId}`, async () => {
          const hub = await import("@/lib/atendimento/whatsapp.server");
          try {
            const result = await hub.deleteEvolutionInstance(params.shopId, ctx.userId);
            return { status: 200, body: { ok: true, data: result } };
          } catch (e) {
            const conflict = evolutionOperationConflict(e);
            if (conflict) return conflict;
            throw e;
          }
        });
      }),
    },
  },
});
