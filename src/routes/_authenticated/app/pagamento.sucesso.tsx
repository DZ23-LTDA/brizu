import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useActiveShop } from "@/hooks/use-active-shop";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/_authenticated/app/pagamento/sucesso")({
  // a loja paga vem no success_url (checkout-do-plano.server.ts); é só uma pista,
  // conferida abaixo contra os vínculos de quem está logado
  validateSearch: (search: Record<string, unknown>): { loja?: string } => ({
    loja: typeof search.loja === "string" && UUID.test(search.loja) ? search.loja : undefined,
  }),
  component: PagamentoSucessoPage,
});

const ACTIVE_STATUSES = new Set(["active", "trialing"]);
/** Quem pode ver o estado da assinatura da loja (dono e gestão). */
const PAPEIS_DO_PLANO = ["owner", "admin", "manager"] as const;

/**
 * Retorno do checkout (Stripe `success_url`).
 *
 * `success_url` só significa que o navegador voltou — a aprovação real chega
 * pelo webhook, de forma assíncrona, e atualiza `shops.plan_status`. A tela
 * consulta esse estado e só afirma pagamento quando o provedor confirmou.
 *
 * Qual loja: a do `?loja=` se quem está logado é dono/gestor dela; senão a loja
 * ativa (useActiveShop). Antes era a primeira loja do dono (`get_my_shop_id`):
 * quem tinha duas lojas pagava a B e via o estado da A.
 */
function PagamentoSucessoPage() {
  const { loja } = Route.useSearch();
  const { user } = useAuth();
  const ativa = useActiveShop({ kind: "admin" });

  const { data, isLoading, isError } = useQuery({
    queryKey: ["pagamento-sucesso", user?.id ?? null, loja ?? null, ativa.shopId],
    enabled: !!user && !ativa.loading,
    queryFn: async () => {
      let shopId: string | null = null;
      if (loja && user) {
        const { data: vinculo, error: erroVinculo } = await supabase
          .from("shop_members")
          .select("shop_id")
          .eq("user_id", user.id)
          .eq("shop_id", loja)
          .in("role", [...PAPEIS_DO_PLANO])
          .limit(1)
          .maybeSingle();
        // falha ao conferir NÃO é "não é membro": sem isso a tela cairia na loja
        // ativa e poderia afirmar o pagamento de outra loja. Erro → tenta de novo.
        if (erroVinculo) throw erroVinculo;
        if (vinculo) {
          shopId = loja;
        } else {
          // dona registrada só em shops.owner_id (loja antiga/importada sem a
          // linha em shop_members) também é reconhecida, como no get_my_shop_id
          const { data: dona, error: erroDona } = await supabase
            .from("shops")
            .select("id")
            .eq("id", loja)
            .eq("owner_id", user.id)
            .maybeSingle();
          if (erroDona) throw erroDona;
          if (dona) shopId = loja;
        }
      }
      shopId ??= ativa.shopId;
      if (!shopId) return { status: null as string | null };
      const { data: shop, error: erroLoja } = await supabase
        .from("shops")
        .select("plan_status")
        .eq("id", shopId)
        .maybeSingle();
      if (erroLoja) throw erroLoja;
      return { status: shop?.plan_status ?? null };
    },
    refetchInterval: (query) =>
      ACTIVE_STATUSES.has(query.state.data?.status ?? "") ? false : 3000,
    refetchIntervalInBackground: false,
  });

  const confirmed = ACTIVE_STATUSES.has(data?.status ?? "");
  // não conseguimos ler (rede, permissão): diz isso, sem afirmar nada; o
  // refetchInterval continua tentando
  const semLeitura = !confirmed && isError && !data;
  const pending =
    !confirmed && !semLeitura && (isLoading || ativa.loading || data?.status !== null);

  return (
    <div className="container max-w-md py-12">
      <Card>
        <CardContent className="pt-8 text-center space-y-4">
          {confirmed ? (
            <>
              <CheckCircle2 className="h-16 w-16 text-status-sucesso-fg mx-auto" />
              <h1 className="text-2xl font-bold">Pagamento aprovado</h1>
              <p className="text-muted-foreground">
                O provedor confirmou a cobrança. Você já pode usar os serviços.
              </p>
            </>
          ) : semLeitura ? (
            <>
              <AlertCircle className="h-16 w-16 text-status-aviso-fg mx-auto" />
              <h1 className="text-2xl font-bold">Não conseguimos conferir agora</h1>
              <p className="text-muted-foreground">
                Não foi possível ler o estado do pagamento. Vamos tentar de novo sozinhos; se
                continuar assim, recarregue a página em instantes.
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
              <AlertCircle className="h-16 w-16 text-status-aviso-fg mx-auto" />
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
