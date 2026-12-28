import { logger } from "@/lib/infra/logger";
/**
 * Webhook Stripe (cartão) — endpoint público fixo.
 *
 * URL de produção: https://brizu.com.br/webhook/stripe?env=live
 * URL sandbox:     https://brizu.com.br/webhook/stripe?env=sandbox
 *
 * Eventos escutados:
 *   - customer.subscription.created
 *   - customer.subscription.updated
 *   - customer.subscription.deleted
 *   - invoice.payment_succeeded
 *   - invoice.payment_failed
 *   - checkout.session.completed / async_payment_succeeded / async_payment_failed /
 *     expired — só as sessões de cobrança do cliente final (B11.2,
 *     src/lib/financeiro/cobranca-cliente-webhook.server.ts)
 *   - refund.created / refund.updated / refund.failed / charge.refund.updated /
 *     charge.refunded — estornos dessa cobrança (B11.5) e da assinatura do plano
 *   - charge.dispute.created / updated / closed / funds_withdrawn /
 *     funds_reinstated — contestação da assinatura do plano
 */
import { createFileRoute } from "@tanstack/react-router";
import type Stripe from "stripe";
import { type StripeEnv, ambienteStripe, verifyWebhook } from "@/lib/financeiro/stripe.server";

/** Estorno ou contestação: reconfere as assinaturas pagas por essa cobrança. Nenhuma, se não for do plano. */
async function conferirCobrancaDaAssinatura(
  evento: Stripe.Event,
  env: StripeEnv,
  eventId: string,
): Promise<void> {
  if (evento.account) return;
  const objeto = evento.data.object as Stripe.Charge | Stripe.Refund | Stripe.Dispute;
  const cobranca =
    objeto.object === "charge"
      ? objeto
      : typeof objeto.charge === "string"
        ? objeto.charge
        : objeto.charge?.id;
  if (!cobranca) return;
  const { createStripeClient } = await import("@/lib/financeiro/stripe.server");
  const { assinaturasDaCobranca } =
    await import("@/lib/financeiro/billing/pagamento-desfeito.server");
  const { sincronizarAssinatura } =
    await import("@/lib/financeiro/billing/sincronizar-assinatura.server");
  const stripe = createStripeClient(env);
  for (const id of await assinaturasDaCobranca(stripe, cobranca)) {
    await sincronizarAssinatura(id, env, eventId, stripe);
  }
}

async function handleWebhook(req: Request, env: StripeEnv) {
  const event = await verifyWebhook(req, env);
  const eventId = `stripe_${event.id}`;

  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "invoice.payment_succeeded":
    case "invoice.payment_failed": {
      const stripeClient = (await import("@/lib/financeiro/stripe.server")).createStripeClient(env);
      // `Invoice.subscription` existe na versão da API em uso, mas foi removido
      // dos tipos do SDK. Declarado explicitamente em vez de apagado com `any`.
      const invoice = event.data.object as Stripe.Invoice & {
        subscription?: string | Stripe.Subscription | null;
        parent?: { subscription_details?: { subscription?: string | null } | null } | null;
      };
      // (versões novas da API levam a assinatura da fatura em parent)
      const subscriptionRef = event.type.startsWith("invoice.")
        ? (invoice.subscription ?? invoice.parent?.subscription_details?.subscription ?? null)
        : (event.data.object as unknown as Stripe.Subscription);
      const subId = typeof subscriptionRef === "string" ? subscriptionRef : subscriptionRef?.id;
      if (!subId) {
        // fatura avulsa (sem assinatura): nada a sincronizar
        logger.warn("[webhook/stripe] evento sem assinatura", { type: event.type, eventId });
        break;
      }
      const { sincronizarAssinatura } =
        await import("@/lib/financeiro/billing/sincronizar-assinatura.server");
      await sincronizarAssinatura(subId, env, eventId, stripeClient);
      break;
    }

    // B11.2: cobrança do cliente final (customer_payments). A sessão de
    // assinatura também gera estes eventos; sem `metadata.brizu_pagamento` o
    // handler devolve false e nada acontece.
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired": {
      const { tratarEventoCobrancaCliente } =
        await import("@/lib/financeiro/cobranca-cliente-webhook.server");
      const { createStripeClient } = await import("@/lib/financeiro/stripe.server");
      await tratarEventoCobrancaCliente(event, () => createStripeClient(env));
      break;
    }

    // B11.5: estornos da cobrança do cliente final (cobrança de destino: os
    // eventos chegam à plataforma). Estorno que não é do Brizu é ignorado.
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
    case "charge.refund.updated":
    case "charge.refunded": {
      const { tratarEventoEstorno } =
        await import("@/lib/financeiro/cobranca-cliente-webhook.server");
      const { createStripeClient } = await import("@/lib/financeiro/stripe.server");
      const doClienteFinal = await tratarEventoEstorno(event, () => createStripeClient(env));
      if (doClienteFinal || event.account) break;
      // a devolução pedida pela plataforma é conferida antes: a escolha feita na tela decide o que acontece com o plano
      const { tratarAvisoDeEstorno } =
        await import("@/lib/financeiro/billing/devolucao-do-plano.server");
      await tratarAvisoDeEstorno(
        event.data.object as Stripe.Charge | Stripe.Refund,
        createStripeClient(env),
      );
      await conferirCobrancaDaAssinatura(event, env, eventId);
      break;
    }

    // contestação, da cobrança do cliente final (20261124003310) e da assinatura (R64-D). A que é do cliente final não
    // chega à assinatura. Na cobrança de destino, os eventos chegam à plataforma.
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed":
    case "charge.dispute.funds_withdrawn":
    case "charge.dispute.funds_reinstated": {
      const { tratarEventoContestacao } = await import("@/lib/financeiro/contestacao.server");
      const { createStripeClient } = await import("@/lib/financeiro/stripe.server");
      const doClienteFinal = await tratarEventoContestacao(event, () => createStripeClient(env));
      if (!doClienteFinal) await conferirCobrancaDaAssinatura(event, env, eventId);
      break;
    }

    default:
      break;
  }
}

export const Route = createFileRoute("/webhook/stripe")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const rawEnv = new URL(request.url).searchParams.get("env");
        if (rawEnv !== "sandbox" && rawEnv !== "live") {
          // Antes isto respondia 200 {"received":true,"ignored":"invalid env"}.
          // Nao era falha de seguranca — nada era processado — mas era pior de
          // outro jeito: um endpoint cadastrado na Stripe SEM o `?env=` recebia
          // 200 para sempre. A Stripe marca como entregue, para de tentar, e
          // TODO evento de pagamento e descartado em silencio. Ninguem descobre
          // ate faltar dinheiro no relatorio.
          //
          // Com 400 a Stripe retenta e a configuracao errada aparece no painel
          // dela como falha de entrega, que e onde quem configurou vai olhar.
          logger.error(
            "[webhook/stripe] chamada sem `?env=sandbox|live` — evento recusado. " +
              "Verifique a URL cadastrada no painel da Stripe.",
            { env: rawEnv },
          );
          return new Response("Missing or invalid `env` query param", { status: 400 });
        }
        // Só processa eventos do ambiente EFETIVO do deploy (o mesmo do Connect,
        // da cobrança e do billing). Um endpoint de sandbox cadastrado num deploy
        // live (ou o contrário) poderia marcar como pago, com evento de teste, um
        // agendamento ou assinatura real. Outro ambiente: 400 e nada é gravado —
        // como no `?env` ausente acima, a falha de entrega aparece no painel da
        // Stripe (e um 2xx antes da assinatura seria "aceitar" chamada sem
        // autenticação). Ambiente mal configurado: 503, a Stripe reenvia depois.
        let ambienteDoDeploy: StripeEnv;
        try {
          ambienteDoDeploy = ambienteStripe();
        } catch (e) {
          logger.error("[webhook/stripe] ambiente da Stripe mal configurado — evento adiado", e);
          // corpo genérico: o detalhe fica no log (nada de oráculo antes da assinatura)
          return new Response("Webhook error", { status: 503 });
        }
        if (rawEnv !== ambienteDoDeploy) {
          logger.error(
            "[webhook/stripe] evento de outro ambiente recusado — confira a URL cadastrada na Stripe",
            { recebido: rawEnv, doDeploy: ambienteDoDeploy },
          );
          return new Response("Webhook error", { status: 400 });
        }
        try {
          await handleWebhook(request, rawEnv as StripeEnv);
          return Response.json({ received: true });
        } catch (e) {
          logger.error("[webhook/stripe] error:", e);
          return new Response("Webhook error", { status: 400 });
        }
      },
    },
  },
});
