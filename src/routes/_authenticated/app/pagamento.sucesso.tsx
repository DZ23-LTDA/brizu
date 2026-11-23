import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated/app/pagamento/sucesso")({
  component: PagamentoSucessoPage,
});

const ACTIVE_STATUSES = new Set(["active", "trialing"]);

/**
 * Retorno do checkout (Stripe `success_url`).
 *
 * A página afirmava "Pagamento aprovado / Recebemos a confirmação. Você já pode
 * usar os serviços." de forma estática, sem uma única chamada ao servidor.
 * `success_url` só significa que o navegador voltou — a aprovação real chega
 * pelo webhook, de forma assíncrona, e atualiza `shops.plan_status`. Enquanto
 * isso não acontece, a tela declarava um fato que ninguém tinha verificado.
 */
function PagamentoSucessoPage() {
  const { data, isLoading } = useQuery({
    queryKey: ["pagamento-sucesso"],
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
    refetchInterval: (query) =>
      ACTIVE_STATUSES.has(query.state.data?.status ?? "") ? false : 3000,
    refetchIntervalInBackground: false,
  });

  const confirmed = ACTIVE_STATUSES.has(data?.status ?? "");
  const pending = !confirmed && (isLoading || data?.status !== null);

  return (
    <div className="container max-w-md py-12">
      <Card>
        <CardContent className="pt-8 text-center space-y-4">
          {confirmed ? (
            <>
              <CheckCircle2 className="h-16 w-16 text-green-700 dark:text-green-400 mx-auto" />
              <h1 className="text-2xl font-bold">Pagamento aprovado</h1>
              <p className="text-muted-foreground">
                O provedor confirmou a cobrança. Você já pode usar os serviços.
              </p>
            </>
          ) : pending ? (
            <>
              <Clock className="h-16 w-16 text-muted-foreground mx-auto animate-pulse" />
              <h1 className="text-2xl font-bold">Confirmando o pagamento…</h1>
              <p className="text-muted-foreground">
                Estamos aguardando a confirmação do provedor. Costuma levar alguns segundos.
              </p>
            </>
          ) : (
            <>
              <AlertCircle className="h-16 w-16 text-amber-700 dark:text-amber-400 mx-auto" />
              <h1 className="text-2xl font-bold">Ainda não confirmamos</h1>
              <p className="text-muted-foreground">
                Não localizamos uma assinatura ativa nesta conta. Se o pagamento acabou de sair,
                aguarde um instante; se você desistiu no meio, nada foi cobrado.
              </p>
            </>
          )}
          <Button asChild className="w-full">
            <Link to="/app/historico">Voltar ao início</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
