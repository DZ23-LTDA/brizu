import { getRequest } from "@tanstack/react-start/server";
import { getClientIp } from "@/lib/infra/rate-limit.server";

/**
 * IP e navegador de quem fez o pedido, para a auditoria da plataforma. O IP é o do limitador: o que o
 * NOSSO proxy escreveu. O primeiro valor do cabeçalho quem escreve é a própria pessoa.
 */
export function origemDoPedido(): { ip: string | null; navegador: string | null } {
  try {
    const pedido = getRequest();
    const ip = getClientIp(pedido);
    return {
      ip: ip === "unknown" ? null : ip,
      navegador: pedido.headers.get("user-agent"),
    };
  } catch {
    // fora de um pedido (rotina do servidor)
    return { ip: null, navegador: null };
  }
}
