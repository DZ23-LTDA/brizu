import { formatCents, formatDateBR } from "@/lib/comum/format";
import { AvisoPlanosNoApp } from "@/components/app-nativo/aviso-planos-no-app";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useActiveShop } from "@/hooks/use-active-shop";
import { diaNaLoja, relogioDaLoja } from "@/lib/shop-clock";
import { useVencimentoDoPlano } from "@/hooks/use-vencimento-do-plano";
import { OQueContinua } from "@/components/admin/o-que-continua";
import { useEstadoDoPlano } from "@/hooks/use-estado-do-plano";
import { CartaoEFaturas } from "@/components/assinatura/cartao-e-faturas";
import {
  renovacaoNoCartao,
  type RenovacaoNoCartao,
} from "@/lib/financeiro/billing/cartao-e-faturas";
import { cobrancaDaLoja } from "@/lib/financeiro/billing/cartao-e-faturas.functions";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  CreditCard,
  History,
  CheckCircle2,
  AlertCircle,
  Calendar,
  Zap,
  Clock,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/**
 * O dia do vencimento no fuso da LOJA (não no do navegador): um vencimento às 22:00 de São Paulo é 01:00 do
 * dia seguinte em UTC, e o navegador de quem viaja diria outro dia. "N/A" se a data não for válida.
 */
function diaDoVencimento(instante: string, fuso: string): string {
  const quando = new Date(instante);
  if (Number.isNaN(quando.getTime())) return "N/A";
  const [ano, mes, dia] = diaNaLoja(quando, fuso).split("-").map(Number);
  if (!ano || !mes || !dia) return "N/A";
  return format(new Date(ano, mes - 1, dia, 12), "dd 'de' MMMM, yyyy", { locale: ptBR });
}

const TEXTO_DA_RENOVACAO: Partial<Record<RenovacaoNoCartao, string>> = {
  renova: "Sua assinatura será renovada automaticamente no cartão cadastrado.",
  termina: "O cancelamento está marcado: a assinatura não será renovada.",
  atrasada: "O último pagamento não foi aprovado. Regularize em Cartão e faturas.",
  pausada: "A assinatura está pausada: não há renovação marcada.",
  paga_pela_anterior:
    "Pago pela dona anterior. Depois disso, a assinatura precisa ser no seu nome.",
  de_outra_pessoa: "A renovação é cobrada de quem contratou a assinatura.",
};

export const Route = createFileRoute("/_authenticated/admin/assinaturas")({
  component: AssinaturasPage,
});

function AssinaturasPage() {
  const { shop, loading: shopLoading } = useActiveShop({ kind: "admin" });
  // o hook da loja não traz plan_expires_at (lista de colunas seguras): leitura própria, compartilhada
  const { vencimento, carregando: carregandoVencimento } = useVencimentoDoPlano(shop?.id);

  // a situação vem do servidor: pela RLS a tela só leria a assinatura contratada por esta conta
  const lerCobranca = useServerFn(cobrancaDaLoja);
  const cobranca = useQuery({
    queryKey: ["cobranca-da-loja", shop?.id],
    enabled: !!shop?.id,
    retry: 1,
    queryFn: () => lerCobranca({ data: { loja: shop!.id } }),
  });
  const acesso = useEstadoDoPlano(shop?.id)?.access ?? null;

  const { data: pixCharges, isLoading: loadingPix } = useQuery({
    queryKey: ["pix_charges", shop?.id],
    queryFn: async () => {
      if (!shop?.id) return null;
      // só dona e sócia leem, e os códigos do Pix não saem do servidor (20261124003584)
      const { data } = await supabase
        .from("pix_charges")
        .select("id, plan_code, amount_cents, status, created_at")
        .eq("shop_id", shop.id)
        .order("created_at", { ascending: false })
        .limit(5);
      return data;
    },
    enabled: !!shop?.id,
  });

  /**
   * Cartão, faturas e cancelamento na página do provedor
   * (POST /api/shops/:shopId/billing/stripe/portal). O cancelamento acontece
   * no portal — o frontend nunca altera plan_status por conta própria; a
   * mudança volta pelo webhook assinado.
   */
  const portal = useMutation({
    mutationFn: async () => {
      if (!shop?.id) throw new Error("Nenhuma empresa selecionada.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Sessão expirada. Entre novamente.");
      const res = await fetch(`/api/shops/${shop.id}/billing/stripe/portal`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = (await res.json().catch(() => null)) as
        | { ok: true; data: { portalUrl: string } }
        | { ok: false; error?: { code?: string; message?: string } }
        | null;
      if (!res.ok || !json || json.ok !== true) {
        const code = json && json.ok === false ? json.error?.code : undefined;
        throw new Error(
          code === "NOT_CONFIGURED"
            ? "O pagamento no cartão ainda não está disponível."
            : code === "FORBIDDEN"
              ? "Só quem contratou a assinatura pode abrir o cartão e as faturas."
              : code === "NO_BILLING_ACCOUNT"
                ? "Não há cartão cadastrado nesta empresa."
                : code === "SHARED_BILLING_ACCOUNT"
                  ? "Este cadastro também tem dados de outra pessoa. Fale com o suporte do Brizu."
                  : "Não foi possível abrir o cartão e as faturas agora. Tente de novo em instantes.",
        );
      }
      return json.data.portalUrl;
    },
    onSuccess: (url) => {
      window.location.href = url;
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  if (shopLoading || loadingPix) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-48" />
        <div className="grid md:grid-cols-2 gap-6">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }

  const renovacao = renovacaoNoCartao(cobranca.data);
  const isStripe = renovacao !== "nao";
  const naoConferida = cobranca.isError || cobranca.data?.situacao === "nao_e_dona";
  const isPix = !isStripe && (pixCharges?.length ?? 0) > 0;
  // `plan_status`/`plan` podem ser null (loja nunca assinou). Antes a tela
  // preenchia "trialing"/"Starter" nesses casos e afirmava um contrato que não
  // existe. Agora null é null.
  const status = shop?.plan_status ?? null;
  const planName = shop?.plan ?? null;
  const expiresAt = vencimento;

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-foreground">Minha Assinatura</h1>
        <p className="text-muted-foreground mt-1">
          Gerencie seu plano, faturas e formas de pagamento.
        </p>
      </div>

      <div className="grid md:grid-cols-3 gap-6">
        {/* Status do Plano */}
        <div className="space-y-6 md:col-span-2">
          <Card className="border-primary/20 bg-card/50 backdrop-blur-sm relative overflow-hidden">
            <div className="absolute top-0 right-0 p-6 opacity-10 pointer-events-none">
              <Zap className="w-32 h-32 text-primary" />
            </div>

            <CardHeader>
              <div className="flex justify-between items-start">
                <div>
                  <CardTitle className="text-2xl">
                    {planName ? `Plano ${planName}` : "Sem plano contratado"}
                  </CardTitle>
                  <CardDescription className="mt-1">
                    {status === "active"
                      ? "Sua assinatura está ativa e regularizada."
                      : status === null
                        ? "Não encontramos nenhuma assinatura nesta empresa."
                        : "Sua assinatura requer atenção."}
                  </CardDescription>
                </div>
                <Badge
                  variant={status === "active" ? "default" : "destructive"}
                  className="px-3 py-1 text-sm font-semibold capitalize"
                >
                  {status === "active" ? (
                    <span className="flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Ativo
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5" /> {status ?? "sem plano"}
                    </span>
                  )}
                </Badge>
              </div>
            </CardHeader>

            <CardContent className="space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-accent/30 border border-border/50">
                  <div className="flex items-center gap-2 text-muted-foreground text-sm mb-1">
                    <Calendar className="w-4 h-4" /> Próxima cobrança
                  </div>
                  <div className="text-xl font-bold">
                    {carregandoVencimento ? (
                      <Skeleton className="h-7 w-40" />
                    ) : expiresAt ? (
                      diaDoVencimento(expiresAt, relogioDaLoja(shop))
                    ) : (
                      "N/A"
                    )}
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-accent/30 border border-border/50">
                  <div className="flex items-center gap-2 text-muted-foreground text-sm mb-1">
                    <CreditCard className="w-4 h-4" /> Método de pagamento
                  </div>
                  <div className="text-xl font-bold flex items-center gap-2">
                    {cobranca.isLoading ? (
                      <Skeleton className="h-7 w-40" />
                    ) : naoConferida ? (
                      "Não conferido"
                    ) : isStripe ? (
                      <>
                        Cartão de Crédito{" "}
                        <Badge variant="outline" className="text-xs">
                          Stripe
                        </Badge>
                      </>
                    ) : isPix ? (
                      <>
                        PIX{" "}
                        <Badge variant="outline" className="text-xs">
                          Manual
                        </Badge>
                      </>
                    ) : (
                      "Não configurado"
                    )}
                  </div>
                </div>
              </div>
            </CardContent>

            <CardFooter className="flex flex-wrap gap-3 border-t bg-muted/20 pt-6">
              {/* no app nativo: sem contratar, mudar ou abrir o portal de pagamento */}
              <AvisoPlanosNoApp className="w-full p-3" />
              {/* /checkout é o único lugar do produto que escolhe plano + ciclo e cria
                a sessão Stripe/Woovi no servidor. Escolher um plano-alvo aqui seria
                chutar: `shops.plan` usa a taxonomia da plataforma, não os planCodes
                do Stripe. */}
              <Button asChild className="gap-2 bg-gold hover:bg-gold/90 text-gold-foreground">
                <Link to="/checkout" search={shop?.id ? { shop_id: shop.id } : {}}>
                  {planName ? "Mudar de plano" : "Contratar um plano"}
                  <Zap className="w-4 h-4 fill-gold-foreground" />
                </Link>
              </Button>
              <Button variant="outline" asChild>
                <Link to="/admin/configuracoes/integracoes">Gerenciar Integrações</Link>
              </Button>
              {["renova", "atrasada", "pausada"].includes(renovacao) && (
                <Button
                  variant="ghost"
                  className="so-web text-muted-foreground ml-auto"
                  disabled={portal.isPending || !shop?.id}
                  onClick={() => portal.mutate()}
                >
                  {portal.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                  Cancelar Assinatura
                </Button>
              )}
            </CardFooter>
          </Card>
          {shop && acesso && acesso !== "FULL" && (
            <OQueContinua shopId={shop.id} emTeste={acesso === "TRIAL"} />
          )}
          {shop && (
            <CartaoEFaturas
              cobranca={cobranca.data}
              acesso={acesso}
              falhou={cobranca.isError}
              tentando={cobranca.isFetching}
              onTentarDeNovo={() => void cobranca.refetch()}
              abrindo={portal.isPending}
              onAbrir={() => portal.mutate()}
            />
          )}
        </div>

        {/* Resumo Financeiro / Info Rapida */}
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-lg flex items-center gap-2">
                <History className="w-4 h-4" /> Histórico Recente
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                {pixCharges?.length ? (
                  pixCharges.map((tx) => (
                    <div key={tx.id} className="flex items-center justify-between text-sm">
                      <div className="flex flex-col">
                        <span className="font-medium">PIX {tx.plan_code}</span>
                        <span className="text-xs text-muted-foreground">
                          {formatDateBR(tx.created_at, relogioDaLoja(shop))}
                        </span>
                      </div>
                      <div className="flex flex-col items-end">
                        <span className="font-bold">{formatCents(tx.amount_cents)}</span>
                        <Badge variant="outline" className="text-xs h-5">
                          {tx.status}
                        </Badge>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-muted-foreground text-center py-4">
                    Nenhuma transação encontrada.
                  </p>
                )}
              </div>
            </CardContent>
            {/* Não existe tela de histórico completo de cobranças: para Stripe o
                extrato fica no portal ("Cartão e faturas"), e para
                PIX a lista abaixo já é tudo o que o servidor guarda. Botão morto
                removido em vez de mantido sem destino. */}
          </Card>

          <Card className="bg-primary/5 border-primary/20">
            <CardHeader className="pb-3">
              <CardTitle className="text-lg flex items-center gap-2">
                <Clock className="w-4 h-4 text-primary" /> Renovação Automática
              </CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground leading-relaxed">
              {/* Não existe rotina de aviso prévio: `billing-reconcile` só age DEPOIS
                  do vencimento, com 3 dias de tolerância antes de marcar past_due. */}
              {cobranca.isLoading ? (
                <Skeleton className="h-4 w-full" />
              ) : naoConferida ? (
                "Não foi possível conferir a renovação agora."
              ) : (
                (TEXTO_DA_RENOVACAO[renovacao] ??
                (isPix
                  ? "Pagamentos via PIX não renovam sozinhos: gere uma nova cobrança antes do vencimento. Depois dele há 3 dias de tolerância; passando disso o plano fica como pendente."
                  : "Nenhuma forma de pagamento ativa nesta empresa."))
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
