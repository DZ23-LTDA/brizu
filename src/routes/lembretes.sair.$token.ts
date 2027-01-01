/**
 * Saída dos lembretes por e-mail (R62, F2 da 3275).
 *
 *   GET  /lembretes/sair/<token>  Só MOSTRA o que vai acontecer e o botão. NÃO muda nada: antivírus e
 *        leitores de e-mail abrem links sozinhos (prévia, verificação).
 *   POST /lembretes/sair/<token>  Grava (brizu_sair_pelo_link). É o clique no botão da página E o toque
 *        no "cancelar inscrição" do Gmail (RFC 8058, corpo List-Unsubscribe=One-Click), por isso aceita
 *        sem conferir Origin: o token é a credencial, e ele só serve para DESLIGAR o e-mail.
 *
 * Token bem formado dá a MESMA página de "Pronto", exista ou não; formato errado (link cortado) diz que o
 * link está incompleto, sem consultar o banco. O token nunca é refletido na página nem vai para o log. Limite por IP (o botão do Gmail
 * chega dos servidores do Google, que dividem IP e não repetem: por isso o teto é folgado).
 */
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp } from "@/lib/infra/rate-limit.server";
import {
  paginaDeConfirmacao,
  paginaDePronto,
  paginaDeTenteDeNovo,
  paginaDeMuitosPedidos,
  paginaDeLinkIncompleto,
} from "@/lib/avisos/pagina-de-saida";

/** 64 caracteres hexadecimais, como o banco sorteia. Qualquer outra forma nem consulta o banco. */
const TOKEN_VALIDO = /^[0-9a-f]{64}$/;

export const Route = createFileRoute("/lembretes/sair/$token")({
  server: {
    handlers: {
      GET: async ({ params }: { params: { token?: string } }) =>
        TOKEN_VALIDO.test(params.token ?? "") ? paginaDeConfirmacao() : paginaDeLinkIncompleto(),

      POST: async ({ request, params }: { request: Request; params: { token?: string } }) => {
        // o formato errado não consulta o banco nem gasta o limite
        const token = params.token ?? "";
        if (!TOKEN_VALIDO.test(token)) return paginaDeLinkIncompleto();

        const ip = getClientIp(request);
        const limite = await checkRateLimit(`lembretes_sair:${ip}`, 1000, 3600);
        if (!limite.allowed) return paginaDeMuitosPedidos(limite.retryAfter);

        try {
          const { sairPeloLink } = await import("@/lib/avisos/sair-pelo-link.server");
          await sairPeloLink(token);
          return paginaDePronto();
        } catch (e) {
          logger.error(
            "[lembretes-sair] gravar a saída falhou",
            e instanceof Error ? e.message : "erro",
          );
          return paginaDeTenteDeNovo();
        }
      },
    },
  },
});
