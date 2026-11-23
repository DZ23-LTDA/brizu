import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CreditCard, QrCode, ShieldCheck, ArrowRight, Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { paymentsClient } from "@/lib/payments-api";
import { useAuth } from "@/hooks/use-auth";
import { useUserContexts } from "@/hooks/use-contexts";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { listProviders } from "@/lib/integration-hub.functions";

export const Route = createFileRoute("/_authenticated/admin/configuracoes/recebimentos")({
  head: () => ({ meta: [{ title: "Recebimentos — Configurações" }] }),
  component: RecebimentosPage,
});

type ProviderState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; enabled: boolean; providerLabel: string | null };

function StatusPill({ state }: { state: ProviderState }) {
  if (state.kind === "loading") {
    return (
      <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> verificando…
      </span>
    );
  }
  if (state.kind === "error") {
    return (
      <span className="inline-flex items-center gap-2 text-sm text-destructive" role="alert">
        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> não foi possível verificar
      </span>
    );
  }
  return state.enabled ? (
    <Badge
      className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20"
      variant="outline"
    >
      Conectado{state.providerLabel ? ` — ${state.providerLabel}` : ""}
    </Badge>
  ) : (
    <Badge variant="outline" className="text-muted-foreground">
      Não configurado
    </Badge>
  );
}

function RecebimentosPage() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const {
    shop,
    loading: shopLoading,
    error: shopError,
  } = useCurrentShop(user?.id, activeCtx?.shopId);
  const fetchProviders = useServerFn(listProviders);

  const providers = useQuery({
    queryKey: ["integration-providers", shop?.id],
    enabled: !!shop?.id,
    queryFn: () => fetchProviders({ data: { shop_id: shop!.id } }),
  });

  function stateFor(provider: string): ProviderState {
    if (shopLoading || providers.isPending) return { kind: "loading" };
    if (shopError) return { kind: "error", message: shopError };
    if (providers.isError) return { kind: "error", message: "falha ao consultar integrações" };
    const row = (providers.data ?? []).find(
      (p) => p.kind === "payments" && p.provider === provider,
    );
    return { kind: "ready", enabled: !!row?.enabled, providerLabel: row ? provider : null };
  }

  const [pixKey, setPixKey] = useState("");
  const settings = useQuery({
    queryKey: ["payments-settings", shop?.id],
    enabled: !!shop?.id,
    queryFn: () => paymentsClient.getSettings(shop!.id),
  });
  const savePixKey = useMutation({
    mutationFn: (chave: string) => paymentsClient.updateSettings(shop!.id, { pixKey: chave }),
    onSuccess: () => {
      setPixKey("");
      toast.success("Chave Pix salva");
      void settings.refetch();
    },
    onError: (e: Error) =>
      toast.error("Não foi possível salvar a chave", { description: e.message }),
  });

  const stripe = stateFor("stripe");
  // O provedor de Pix passou a ser a Woovi; o MisticPay saiu do projeto.
  const pix = stateFor("woovi");

  return (
    <div className="space-y-6 max-w-4xl mx-auto p-4 md:p-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Recebimentos</h1>
        <p className="text-muted-foreground mt-1">
          Configurações financeiras e métodos de pagamento aceitos. O valor, o destino e a comissão
          são sempre definidos pelo servidor — nunca pelo navegador.
        </p>
      </div>

      {providers.isError ? (
        <Card className="border-destructive/30">
          <CardContent className="p-4 flex items-center justify-between gap-4 flex-wrap">
            <p className="text-sm text-muted-foreground">
              Não foi possível carregar o status das integrações de pagamento.
            </p>
            <Button variant="outline" size="sm" onClick={() => void providers.refetch()}>
              Tentar novamente
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-6 md:grid-cols-2">
        <Card className="border-gold/10">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CreditCard className="h-5 w-5 text-gold-ink" aria-hidden="true" />
              Cartão (Stripe)
            </CardTitle>
            <CardDescription>Receba via cartão de crédito e débito com segurança.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="p-4 rounded-lg bg-muted/50 border border-border">
              <p className="text-sm flex items-center gap-2 flex-wrap">
                <span>Status:</span>
                <StatusPill state={stripe} />
              </p>
            </div>
            <Button asChild className="w-full">
              <Link to="/admin/configuracoes/integracoes">
                {stripe.kind === "ready" && stripe.enabled ? "Gerenciar Stripe" : "Conectar Stripe"}
                <ArrowRight className="h-4 w-4 ml-2" aria-hidden="true" />
              </Link>
            </Button>
          </CardContent>
        </Card>

        <Card className="border-gold/10">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <QrCode className="h-5 w-5 text-gold-ink" aria-hidden="true" />
              PIX
            </CardTitle>
            <CardDescription>
              Pagamento instantâneo via PIX. O QR Code é sempre emitido pelo provedor no servidor.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="p-4 rounded-lg bg-muted/50 border border-border">
              <p className="text-sm flex items-center gap-2 flex-wrap">
                <span>Status:</span>
                <StatusPill state={pix} />
              </p>
            </div>
            {/*
              A subconta da Woovi é AMARRADA a uma chave Pix: é para ela que o
              dinheiro desta barbearia vai. A API recusa a criação sem a chave
              ("A chave de pix é necessária") e o produto não a pedia em lugar
              nenhum. Vai cifrada e nunca volta — a tela mostra só os 4 últimos.
            */}
            <div className="space-y-2 border-t border-border pt-4">
              <Label htmlFor="pix-key" className="text-sm font-medium">
                Chave Pix da empresa
              </Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="pix-key"
                  value={pixKey}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPixKey(e.target.value)}
                  placeholder={
                    settings.data?.wooviPixKeyLast4
                      ? `Cadastrada — termina em ${settings.data.wooviPixKeyLast4}`
                      : "CPF/CNPJ, e-mail, telefone ou chave aleatória"
                  }
                  autoComplete="off"
                />
                <Button
                  variant="secondary"
                  disabled={savePixKey.isPending || pixKey.trim().length < 5}
                  onClick={() => savePixKey.mutate(pixKey.trim())}
                >
                  {savePixKey.isPending && (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  Salvar chave
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                É para esta chave que o dinheiro dos seus clientes vai. Confira antes de salvar —
                uma chave errada envia o seu faturamento para a conta de outra pessoa.
              </p>
            </div>

            <Button asChild className="w-full">
              <Link to="/admin/configuracoes/integracoes">
                {pix.kind === "ready" && pix.enabled ? "Gerenciar PIX" : "Ativar PIX"}
                <ArrowRight className="h-4 w-4 ml-2" aria-hidden="true" />
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card className="border-gold/20 bg-muted/30">
        <CardHeader>
          <CardTitle className="text-lg">Políticas de Pagamento</CardTitle>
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
              Sinal, antecipação e regras de no-show ficam em Proteção de Receita, junto das
              políticas de cancelamento.
            </p>
          </div>
          <Button asChild variant="outline">
            <Link to="/admin/protecao">
              Configurar Políticas
              <ArrowRight className="h-4 w-4 ml-2" aria-hidden="true" />
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
