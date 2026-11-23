const clientToken = import.meta.env.VITE_PAYMENTS_CLIENT_TOKEN as string | undefined;

export function PaymentTestModeBanner() {
  if (!clientToken) {
    return (
      <div className="w-full bg-destructive/10 border-b border-destructive/30 px-4 py-2 text-center text-sm text-destructive">
        Checkout em produção não configurado. Conclua o go-live do Stripe para aceitar pagamentos
        reais.
      </div>
    );
  }
  if (clientToken.startsWith("pk_test_")) {
    return (
      <div className="w-full bg-orange-100 dark:bg-orange-950 border-b border-orange-300 dark:border-orange-800 px-4 py-2 text-center text-sm text-orange-800 dark:text-orange-200">
        Pagamentos em modo de teste. Use o cartão 4242 4242 4242 4242 para testar.
      </div>
    );
  }
  return null;
}
