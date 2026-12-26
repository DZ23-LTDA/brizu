import { isIP } from "node:net";
import { getRequest } from "@tanstack/react-start/server";
import { logger } from "@/lib/infra/logger";
import { getClientIp } from "@/lib/infra/rate-limit.server";

/**
 * IP e navegador de quem fez o pedido, para a auditoria da plataforma. O IP é o do limitador: o que o
 * NOSSO proxy escreveu. O primeiro valor do cabeçalho quem escreve é a própria pessoa. O que não é
 * IPv4 nem IPv6 vira nulo e vai ao log sem o conteúdo: a auditoria é gravada do mesmo jeito.
 */
export function origemDoPedido(): { ip: string | null; navegador: string | null } {
  try {
    const pedido = getRequest();
    const ip = getClientIp(pedido);
    const valido = isIP(ip) !== 0;
    if (!valido && ip !== "unknown") {
      logger.warn("[plataforma] IP fora do formato: auditoria gravada sem IP", {
        tamanho: ip.length,
      });
    }
    return {
      ip: valido ? ip : null,
      navegador: pedido.headers.get("user-agent"),
    };
  } catch {
    // fora de um pedido (rotina do servidor)
    return { ip: null, navegador: null };
  }
}
