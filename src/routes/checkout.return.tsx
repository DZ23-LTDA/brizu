import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { privatePageMeta } from "@/lib/seo";

export const Route = createFileRoute("/checkout/return")({
  validateSearch: (search: Record<string, unknown>): { session_id?: string } => ({
    session_id: typeof search.session_id === "string" ? search.session_id : undefined,
  }),
  head: () => privatePageMeta("Retorno do checkout — Brizu"),
  component: ReturnPage,
});

const ACTIVE_STATUSES = new Set(["active", "trialing"]);

/**
 * Retorno do checkout.
 *
 * Esta página afirmava "Pagamento concluído! / Sua assinatura está ativa" de
 * forma estática, decidindo a frase apenas pela presença do query param
 * `session_id` — que nunca era validado. Quem abandonasse o checkout do Stripe e
 * voltasse (ou digitasse a URL) lia que tinha assinatura ativa sem nenhuma
 * cobrança ter ocorrido; e se o webhook falhasse, a UI já tinha afirmado sucesso.
 *
 * A confirmação real é assíncrona: chega pelo webhook do Stripe/MisticPay e
 * atualiza `shops.plan_status`. Então a página consulta esse estado e mostra
 * "processando" enquanto ele não vira ativo. Nada aqui declara pagamento sem o
 * servidor ter confirmado.
 */
function ReturnPage() {
  const { session_id } = Route.useSearch();

  const { data, isLoading } = useQuery({
    queryKey: ["checkout-return", session_id ?? null],
    queryFn: async () => {
      const { data: shopId } = await supabase.rpc("get_my_shop_id");
      if (!shopId) return { status: null as string | null };
      const { data: shop } = await supabase
        .from("shops")
        .select("plan_status")
        .eq("id", shopId)
        .maybeSingle();
      return { status: shop?.plan_status ?? null };
    },
    // O webhook costuma chegar em segundos; para de insistir assim que confirmar.
    refetchInterval: (query) =>
      ACTIVE_STATUSES.has(query.state.data?.status ?? "") ? false : 3000,
    refetchIntervalInBackground: false,
  });

  const confirmed = ACTIVE_STATUSES.has(data?.status ?? "");
  const pending = !confirmed && (isLoading || data?.status !== null);

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <div className="max-w-md w-full text-center space-y-6">
        {confirmed ? (
          <>
            <CheckCircle2 className="h-16 w-16 text-primary mx-auto" />
            <h1 className="text-3xl font-bold">Assinatura ativa</h1>
            <p className="text-muted-foreground">
              O pagamento foi confirmado pelo provedor. Bem-vindo!
            </p>
          </>
        ) : pending ? (
          <>
            <Clock className="h-16 w-16 text-muted-foreground mx-auto animate-pulse" />
            <h1 className="text-3xl font-bold">Confirmando o pagamento…</h1>
            <p className="text-muted-foreground">
              Estamos aguardando a confirmação do provedor. Isso costuma levar alguns segundos —
              pode deixar esta página aberta.
            </p>
          </>
        ) : (
          <>
            <AlertCircle className="h-16 w-16 text-amber-700 dark:text-amber-400 mx-auto" />
            <h1 className="text-3xl font-bold">Ainda não confirmamos</h1>
            <p className="text-muted-foreground">
              Não localizamos uma assinatura ativa nesta conta. Se você concluiu o pagamento agora,
              aguarde um instante e recarregue; se desistiu no meio, nada foi cobrado.
            </p>
          </>
        )}
        <Button asChild className="w-full">
          <Link to="/">Ir para o painel</Link>
        </Button>
      </div>
    </div>
  );
}
