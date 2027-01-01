/**
 * Recusa criar cobrança de plano quando o pedido vem do app nativo (regra das
 * lojas: ver src/lib/infra/app-nativo.ts). A tela já esconde a compra no app; isto
 * garante que nenhum caminho do app crie a cobrança mesmo assim.
 */
import { ehPedidoDoApp } from "@/lib/infra/app-nativo";
import { ApiError } from "../conta/auth-api.server";

export function recusarCompraDePlanoNoApp(request: Request): void {
  if (ehPedidoDoApp(request.headers.get("user-agent"))) {
    throw new ApiError(
      403,
      "PURCHASE_UNAVAILABLE_IN_APP",
      "Os planos não estão disponíveis no app.",
    );
  }
}
