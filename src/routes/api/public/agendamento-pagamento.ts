/**
 * B11.4 — pagamento online do agendamento público (cliente sem login).
 *
 *   GET  /api/public/agendamento-pagamento?loja=<uuid>&servico=<uuid>
 *        Previsão pública: se a loja cobra online por este serviço, quanto e por
 *        quais meios (o assistente avisa antes que o pagamento é na Stripe).
 *   POST /api/public/agendamento-pagamento   { token, acao: "pagar" | "consultar" | "comprovante" }
 *        Só com o token de posse emitido pela rota de agendamento: loja e cliente
 *        saem dele, nunca do corpo. "pagar" abre ou reaproveita o Checkout;
 *        "consultar" diz pago / aguardando (Pix) / pendente / estornado;
 *        "comprovante" devolve o comprovante do pagamento (o mesmo da conta, sem id do provedor).
 *
 * Segurança: rate limit por IP; token inválido, vencido ou de outro agendamento
 * responde o mesmo 401 (sem dizer qual); nada de PII em URL ou log.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";

const UUID = z.string().uuid();
const Corpo = z.object({
  token: z.string().min(10).max(1024),
  acao: z.enum(["pagar", "consultar", "comprovante"]),
});

const json = (corpo: unknown, status: number) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export const Route = createFileRoute("/api/public/agendamento-pagamento")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`agendamento_pagamento_previsao:${ip}`, 120, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);
        const url = new URL(request.url);
        const loja = UUID.safeParse(url.searchParams.get("loja"));
        const servico = UUID.safeParse(url.searchParams.get("servico"));
        const quem = url.searchParams.get("profissional");
        // ausente: uma página aberta antes desta versão; a previsão sai pelo preço do serviço
        const profissional = UUID.nullable().safeParse(quem);
        if (!loja.success || !servico.success || !profissional.success) {
          return json({ ok: false, code: "VALIDATION_ERROR" }, 400);
        }
        try {
          const { previsaoDaCobranca } =
            await import("@/lib/financeiro/pagamento-agendamento.server");
          const data = await previsaoDaCobranca(loja.data, servico.data, profissional.data);
          return json({ ok: true, data }, 200);
        } catch (e) {
          logger.error("[agendamento-pagamento] previsão falhou", e);
          return json({ ok: false, code: "RETRY" }, 503);
        }
      },

      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const corpo = Corpo.safeParse(await request.json().catch(() => null));
        if (!corpo.success) return json({ ok: false, code: "VALIDATION_ERROR" }, 400);
        // limites separados: a tela consulta de tempos em tempos esperando o
        // webhook; abrir o Checkout é o que custa (chamada à Stripe)
        const rl =
          corpo.data.acao === "consultar"
            ? await checkRateLimit(`agendamento_pagamento_consulta:${ip}`, 600, 3600)
            : corpo.data.acao === "comprovante"
              ? // um toque por vez, não polling: contador próprio, para o Pix aguardando não esgotá-lo
                await checkRateLimit(`agendamento_pagamento_comprovante:${ip}`, 120, 3600)
              : await checkRateLimit(`agendamento_pagamento:${ip}`, 30, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { lerTokenDoAgendamento } = await import("@/lib/quest/token-agendamento.server");
        const posse = lerTokenDoAgendamento(corpo.data.token);
        // adulterado, vencido ou malformado: a mesma resposta, sem dizer qual
        if (!posse) return json({ ok: false, code: "TOKEN_INVALIDO" }, 401);

        const servico = await import("@/lib/financeiro/pagamento-agendamento.server");
        try {
          if (corpo.data.acao === "consultar") {
            const situacao = await servico.situacaoDoPagamento(posse);
            // G6, item 8: o prazo real da reserva DESTE agendamento (o do token);
            // só faz sentido enquanto o pagamento está pendente. Falha ao ler a
            // reserva não derruba a consulta: a tela volta ao texto sem prazo.
            const reservadoAte =
              situacao === "pendente" || situacao === "sem_cobranca"
                ? await servico.reservaDoHorario(posse).catch((e) => {
                    logger.error("[agendamento-pagamento] reserva não lida", e);
                    return null;
                  })
                : null;
            // só confere depois do fim: lido antes, a pessoa ainda podia pagar
            const nadaCobrado =
              reservadoAte && Date.parse(reservadoAte) <= Date.now()
                ? await servico.nadaFoiCobrado(posse).catch((e) => {
                    logger.error("[agendamento-pagamento] cobrança não conferida", e);
                    return false;
                  })
                : false;
            const agora = new Date().toISOString();
            return json({ ok: true, data: { situacao, reservadoAte, nadaCobrado, agora } }, 200);
          }
          if (corpo.data.acao === "comprovante") {
            // a loja e a ficha saem do TOKEN; a função do banco confere o agendamento contra as duas
            return json(
              { ok: true, data: { comprovante: await servico.comprovanteDoConvidado(posse) } },
              200,
            );
          }
          const { clienteStripeDaPlataforma } = await import("@/lib/financeiro/payments.server");
          const resposta = await servico.pagarAgendamento(posse, clienteStripeDaPlataforma);
          return json({ ok: true, data: resposta }, 200);
        } catch (e) {
          logger.error("[agendamento-pagamento] falhou", e, { acao: corpo.data.acao });
          return json({ ok: false, code: "RETRY" }, 503);
        }
      },
    },
  },
});
