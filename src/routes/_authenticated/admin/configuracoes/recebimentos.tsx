import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  CreditCard,
  QrCode,
  ShieldCheck,
  ArrowRight,
  Loader2,
  AlertTriangle,
  ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { paymentsClient } from "@/lib/financeiro/payments-api";
import type { StripeAccountStatus } from "@/lib/contracts/payments-core.contract";
import { useActiveShop } from "@/hooks/use-active-shop";
import { AvisoDoPrazoDosTermos } from "@/components/pagamentos/aviso-do-prazo-dos-termos";
import { SinalViaPix } from "@/components/pagamentos/sinal-via-pix";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/configuracoes/recebimentos")({
  head: () => ({ meta: [{ title: "Como receber — Configurações" }] }),
  component: RecebimentosPage,
});

/*
 * Os recebimentos da loja são SÓ pela conta Stripe Connect dela (Express),
 * com cartão e Pix. A Woovi saiu em 2026-11-27 e, com ela, a chave Pix que a
 * loja digitava aqui: o Pix agora é um meio da própria conta Stripe.
 *
 * O status vem de `tenant_payment_accounts.stripe_status`, que só o webhook
 * assinado `account.updated` muda. Antes esta tela lia o hub de integrações,
 * que não sabe nada da conta Connect, e não havia botão que abrisse o cadastro.
 */
const STATUS: Record<
  StripeAccountStatus,
  { texto: string; tom: "ok" | "andamento" | "alerta" | "neutro"; acao: string }
> = {
  NOT_CONNECTED: { texto: "Não conectada", tom: "neutro", acao: "Conectar com a Stripe" },
  ONBOARDING_PENDING: {
    texto: "Cadastro em andamento",
    tom: "andamento",
    acao: "Continuar cadastro na Stripe",
  },
  REQUIREMENTS_DUE: {
    texto: "A Stripe pede mais dados",
    tom: "alerta",
    acao: "Enviar dados à Stripe",
  },
  UNDER_REVIEW: { texto: "Em análise na Stripe", tom: "andamento", acao: "Ver cadastro na Stripe" },
  ACTIVE: { texto: "Ativa", tom: "ok", acao: "Atualizar dados na Stripe" },
  RESTRICTED: { texto: "Com restrição", tom: "alerta", acao: "Resolver na Stripe" },
  DISABLED: { texto: "Desativada", tom: "alerta", acao: "Ver cadastro na Stripe" },
};

const TOM_CLASSE: Record<(typeof STATUS)[StripeAccountStatus]["tom"], string> = {
  ok: "bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/20",
  andamento: "text-foreground",
  alerta: "border-destructive/40 text-destructive",
  neutro: "text-muted-foreground",
};

/** Só segue para uma página da própria Stripe: o link vem do servidor, mas é dinheiro. */
function urlDaStripe(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" && (u.hostname === "stripe.com" || u.hostname.endsWith(".stripe.com"))
    );
  } catch {
    return false;
  }
}

function RecebimentosPage() {
  const doRamo = useTextoDoRamo();
  const { shop, loading: shopLoading, error: shopError } = useActiveShop({ kind: "admin" });

  const settings = useQuery({
    queryKey: ["payments-settings", shop?.id],
    enabled: !!shop?.id,
    queryFn: () => paymentsClient.getSettings(shop!.id),
  });

  const onboarding = useMutation({
    mutationFn: () => paymentsClient.getStripeOnboardingUrl(shop!.id),
    onSuccess: ({ url }) => {
      if (!urlDaStripe(url)) {
        toast.error("A Stripe devolveu um endereço inesperado. Tente de novo.");
        return;
      }
      window.location.assign(url);
    },
    onError: (e: Error) =>
      toast.error("Não foi possível abrir o cadastro na Stripe", {
        description: mensagemDeErroParaTela(e, "Tente de novo em instantes."),
      }),
  });

  // Volta do cadastro hospedado: a Stripe chama o webhook depois; o status pode
  // demorar alguns segundos para mudar.
  useEffect(() => {
    const volta = new URLSearchParams(window.location.search).get("stripe");
    if (volta === "return") {
      toast.success("Cadastro enviado à Stripe", {
        description: "O status atualiza assim que a Stripe confirmar.",
      });
    } else if (volta === "refresh") {
      toast.info("O link do cadastro expirou. Abra de novo para continuar.");
    }
    if (volta) {
      // Tira o ?stripe= da URL: recarregar a página não repete o aviso.
      const url = new URL(window.location.href);
      url.searchParams.delete("stripe");
      window.history.replaceState(window.history.state, "", url.toString());
    }
  }, []);

  const carregando = shopLoading || (!!shop?.id && settings.isPending);
  /*
   * Sem a loja resolvida não há status a mostrar: dizer "Não conectada" para
   * uma conta que pode estar ativa leva o dono a abrir outro cadastro.
   */
  const semLoja = !shopLoading && (!!shopError || !shop?.id);
  const falhou = semLoja || settings.isError;
  const status = settings.data?.stripeStatus ?? "NOT_CONNECTED";
  const info = STATUS[status] ?? STATUS.NOT_CONNECTED;
  const ativa = status === "ACTIVE";

  return (
    <div className="space-y-6 max-w-4xl mx-auto p-4 md:p-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Como receber</h1>
        <p className="text-muted-foreground mt-1">
          {doRamo(
            "Os pagamentos dos seus clientes caem na conta Stripe da sua empresa, por cartão ou Pix. O valor, o destino e a comissão são sempre definidos pelo servidor, nunca pelo navegador.",
          )}
        </p>
      </div>

      {shop?.id && !semLoja ? <AvisoDoPrazoDosTermos shopId={shop.id} /> : null}

      <Card className="border-gold/10">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-gold-ink" aria-hidden="true" />
            Conta de recebimentos (Stripe)
          </CardTitle>
          <CardDescription>
            A Stripe guarda os dados da empresa e faz os repasses para a sua conta bancária.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="p-4 rounded-lg bg-muted/50 border border-border">
            <div className="text-sm flex items-center gap-2 flex-wrap">
              <span>Status:</span>
              {carregando ? (
                <span className="inline-flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> verificando…
                </span>
              ) : falhou ? (
                <span className="inline-flex items-center gap-2 text-destructive" role="alert">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> não foi possível
                  verificar
                </span>
              ) : (
                <Badge variant="outline" className={TOM_CLASSE[info.tom]}>
                  {info.texto}
                </Badge>
              )}
            </div>
          </div>

          {falhou ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-muted-foreground">
                {semLoja
                  ? "Não foi possível identificar a sua empresa."
                  : settings.error instanceof Error && /forbidden/i.test(settings.error.message)
                    ? "Só o dono da empresa vê e altera os recebimentos."
                    : "Não foi possível carregar a conta de recebimentos."}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => (semLoja ? window.location.reload() : void settings.refetch())}
              >
                Tentar novamente
              </Button>
            </div>
          ) : (
            <Button
              className="w-full"
              variant={ativa ? "outline" : "default"}
              disabled={carregando || onboarding.isPending || !shop?.id}
              onClick={() => onboarding.mutate()}
            >
              {onboarding.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" />
              ) : null}
              {info.acao}
              <ExternalLink className="h-4 w-4 ml-2" aria-hidden="true" />
            </Button>
          )}

          <ul className="grid gap-3 sm:grid-cols-2 pt-2 border-t border-border">
            <li className="flex gap-3 pt-3">
              <CreditCard className="h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" />
              <div>
                <p className="text-sm font-medium">Cartão</p>
                <p className="text-sm text-muted-foreground">Crédito e débito.</p>
              </div>
            </li>
            <li className="flex gap-3 pt-3">
              <QrCode className="h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" />
              <div>
                <p className="text-sm font-medium">Pix</p>
                <p className="text-sm text-muted-foreground">
                  Pedido junto com o cadastro. Fica disponível quando a Stripe aprovar o Pix na sua
                  conta.
                </p>
              </div>
            </li>
          </ul>
        </CardContent>
      </Card>

      {shop?.id && !semLoja ? <SinalViaPix shopId={shop.id} contexto="recebimentos" /> : null}

      <Card className="border-gold/20 bg-muted/30">
        <CardHeader>
          <CardTitle className="text-lg">Cancelamento e faltas</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-4">
            <div
              className="h-10 w-10 rounded-full bg-gold/10 flex items-center justify-center text-gold-ink shrink-0"
              aria-hidden="true"
            >
              <ShieldCheck className="h-5 w-5" />
            </div>
            <p className="text-sm text-muted-foreground">
              As regras de cancelamento e de falta (no-show) ficam em Proteção de Receita.
            </p>
          </div>
          <Button asChild variant="outline">
            <Link to="/admin/protecao">
              Configurar cancelamento e faltas
              <ArrowRight className="h-4 w-4 ml-2" aria-hidden="true" />
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
