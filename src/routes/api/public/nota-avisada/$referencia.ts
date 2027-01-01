/**
 * O aviso do emissor de que uma nota saiu (Standard Webhooks), num endereço próprio de cada estabelecimento.
 *
 * POST /api/public/nota-avisada/<referência>. O aviso é só uma campainha: o conteúdo não é lido, e a nota só muda
 * quando a rotina pergunta ao emissor. Falsificado não passa da assinatura; repetido ou fora de ordem, não muda nada.
 */
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/nota-avisada/$referencia")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { receberAvisoDaNota } = await import("@/lib/fiscal/aviso-do-emissor.server");
        return receberAvisoDaNota(request, params.referencia);
      },
    },
  },
});
