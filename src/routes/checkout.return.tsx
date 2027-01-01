import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Endereço antigo de retorno do checkout.
 *
 * O retorno do pagamento do plano é /app/pagamento/sucesso (o `success_url` do
 * Stripe em checkout-do-plano.server.ts). Esta rota era uma segunda tela com a
 * mesma lógica; agora só redireciona para lá, que consulta `shops.plan_status`
 * e só declara pagamento depois de o provedor confirmar. O `session_id` antigo
 * nunca foi validado e não é repassado.
 */
export const Route = createFileRoute("/checkout/return")({
  beforeLoad: () => {
    // replace: o Voltar não cai de novo neste endereço (que só redirecionaria outra vez)
    throw redirect({ to: "/app/pagamento/sucesso", statusCode: 301, replace: true });
  },
});
