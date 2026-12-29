import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loader2, QrCode } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { TenantPaymentSettings } from "@/lib/contracts/payments-core.contract";
import { paymentsClient } from "@/lib/financeiro/payments-api";
import { cn } from "@/lib/utils";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * Sinal via Pix com 1 clique (frente G3 do PLANO-BRIZU). Grava a política
 * DEPOSIT que já existe (tenant_payment_accounts: policy_type, deposit_type,
 * deposit_value) pela rota PATCH /api/shops/:shopId/payments/settings, só do
 * dono. A cobrança em si é do servidor (src/lib/financeiro/cobranca-cliente.server.ts):
 * vale para o agendamento online pelo link da loja, sai pela conta Stripe da
 * loja (Pix ou cartão) e só acontece com essa conta ativa. Sem a conta ativa, a
 * política fica gravada e passa a valer quando a Stripe aprovar.
 */
const SINAL_PADRAO = 30;
const SINAL_OPCOES = [20, 30, 50] as const;

type Props = {
  shopId: string;
  /** onde o componente aparece: muda só o caminho para conectar a Stripe */
  contexto: "configurar" | "recebimentos";
  className?: string;
};

export function SinalViaPix({ shopId, contexto, className }: Props) {
  const doRamo = useTextoDoRamo();
  const queryClient = useQueryClient();
  const chave = ["payments-settings", shopId];
  const config = useQuery({
    queryKey: chave,
    queryFn: () => paymentsClient.getSettings(shopId),
  });

  const gravar = useMutation({
    mutationFn: (patch: Partial<Omit<TenantPaymentSettings, "shopId" | "stripeStatus">>) =>
      paymentsClient.updateSettings(shopId, patch),
    onSuccess: (dados, patch) => {
      queryClient.setQueryData(chave, dados);
      toast.success(
        patch.policyType === "NONE"
          ? "Sinal desligado"
          : `Sinal de ${String(patch.depositValue ?? dados.depositValue)}% ligado`,
      );
    },
    onError: (e: Error) =>
      toast.error("Não foi possível salvar o sinal", {
        description: /forbidden/i.test(e.message)
          ? "Só o dono da empresa altera os recebimentos."
          : "Confira a conexão e tente de novo.",
      }),
  });

  const ligar = (percentual: number) =>
    gravar.mutate({
      policyType: "DEPOSIT",
      depositType: "PERCENTAGE",
      depositValue: percentual,
      pixEnabled: true,
    });

  return (
    <Card className={cn("text-left", className)} data-conferido="sinal-via-pix">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <QrCode className="h-5 w-5 text-gold-ink" aria-hidden="true" />
          Sinal via Pix no agendamento online
        </CardTitle>
        <CardDescription>
          {doRamo(
            "O cliente paga uma parte do serviço pelo Pix (ou cartão) ao agendar pelo seu link. O horário só é confirmado depois que o sinal é pago.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {config.isPending ? (
          <div className="space-y-2" aria-busy="true" aria-label="Carregando o sinal">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : config.isError ? (
          <AvisoDeErro
            mensagem={
              config.error instanceof Error && /forbidden/i.test(config.error.message)
                ? "Só o dono da empresa vê e altera o sinal."
                : "Não foi possível carregar o sinal."
            }
            onTentar={() => void config.refetch()}
            tentando={config.isFetching}
          />
        ) : (
          <Estado
            dados={config.data}
            contexto={contexto}
            salvando={gravar.isPending}
            onLigar={ligar}
            onDesligar={() => gravar.mutate({ policyType: "NONE" })}
          />
        )}
        {contexto === "recebimentos" && <AjudaComReservaFalsa />}
      </CardContent>
    </Card>
  );
}

/** Fica fora do Estado: a gerência, que não muda o sinal, também chega aqui pelo sino. */
function AjudaComReservaFalsa() {
  const doRamo = useTextoDoRamo();
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium any-pointer-coarse:py-3">
        Estou recebendo reservas falsas. O que fazer?
      </summary>
      <div className="mt-2 space-y-2 text-muted-foreground">
        <p>
          Cobre o sinal. É o que mais funciona: o horário fica guardado só enquanto a pessoa paga.
          Se ela não pagar no prazo, ele volta a ficar livre. Só o dono liga o sinal.
        </p>
        <p>
          {doRamo(
            "Se vier sempre do mesmo número, abra a ficha do cliente e bloqueie o número. Ele não marca mais sozinho. Os horários já marcados continuam: cancele os que forem falsos.",
          )}
        </p>
        <p>
          O Brizu já limita a 3 os horários em aberto de cada telefone que marca sem entrar na
          conta. Quem usa muitos números diferentes passa por esse limite; só o sinal segura.
        </p>
        <p>
          {doRamo(
            "A Sofia também tem limite: se um número escreve demais, a conversa vai para a sua equipe. Quem nunca foi atendido aí usa no máximo 70% das respostas dela no mês, para não faltar para os seus clientes. Quando essa parte acaba, o sino avisa.",
          )}
        </p>
      </div>
    </details>
  );
}

function Estado({
  dados,
  contexto,
  salvando,
  onLigar,
  onDesligar,
}: {
  dados: TenantPaymentSettings;
  contexto: Props["contexto"];
  salvando: boolean;
  onLigar: (percentual: number) => void;
  onDesligar: () => void;
}) {
  const ligado = dados.policyType === "DEPOSIT";
  const percentual =
    ligado && dados.depositType === "PERCENTAGE" && dados.depositValue != null
      ? Number(dados.depositValue)
      : null;
  const contaAtiva = dados.stripeStatus === "ACTIVE";
  // sinal de valor FIXO: os percentuais só aparecem depois de a dona pedir a
  // troca (um clique acidental não apaga o valor fixo dela)
  const [trocandoFixo, setTrocandoFixo] = useState(false);
  const fixo = ligado && percentual == null;

  return (
    <div className="space-y-4">
      {ligado ? (
        <>
          <p className="text-sm font-medium" role="status">
            {percentual != null
              ? `Ligado: sinal de ${percentual}% do serviço.`
              : "Ligado: sinal de valor fixo por serviço."}
          </p>
          {fixo && !trocandoFixo ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="any-pointer-coarse:min-h-11"
              disabled={salvando}
              onClick={() => setTrocandoFixo(true)}
            >
              Trocar o valor fixo por um percentual
            </Button>
          ) : (
            <fieldset className="space-y-2" disabled={salvando}>
              <legend className="text-sm text-muted-foreground">
                {fixo
                  ? "Escolha o percentual que substitui o valor fixo"
                  : "Quanto cobrar de sinal"}
              </legend>
              <div className="flex flex-wrap gap-2">
                {SINAL_OPCOES.map((p) => (
                  <Button
                    key={p}
                    type="button"
                    size="sm"
                    variant={percentual === p ? "default" : "outline"}
                    aria-pressed={percentual === p}
                    className="any-pointer-coarse:min-h-11"
                    onClick={() => percentual !== p && onLigar(p)}
                  >
                    {p}%
                  </Button>
                ))}
              </div>
            </fieldset>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="any-pointer-coarse:min-h-11"
            disabled={salvando}
            onClick={onDesligar}
          >
            {salvando ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            Desligar o sinal
          </Button>
        </>
      ) : (
        <>
          {dados.policyType === "FULL" && (
            <p className="text-sm text-muted-foreground" role="status">
              Hoje você cobra o valor total do serviço no agendamento online.
            </p>
          )}
          <Button
            type="button"
            className="w-full any-pointer-coarse:min-h-11"
            disabled={salvando}
            onClick={() => onLigar(SINAL_PADRAO)}
          >
            {salvando ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {dados.policyType === "FULL"
              ? `Trocar por sinal de ${SINAL_PADRAO}%`
              : `Cobrar sinal de ${SINAL_PADRAO}% via Pix`}
          </Button>
          <p className="text-xs text-muted-foreground">
            Você muda o percentual ou desliga quando quiser.
          </p>
        </>
      )}

      {!contaAtiva && (
        <div className="rounded-lg border border-border bg-muted/50 p-3 text-sm">
          <p>
            {ligado
              ? "O sinal começa a ser cobrado quando a Stripe aprovar a sua conta de recebimentos."
              : "O sinal só é cobrado com a conta de recebimentos (Stripe) ativa."}
          </p>
          {contexto === "configurar" ? (
            <Link
              to="/admin/configuracoes/recebimentos"
              className="mt-1 inline-block font-medium text-gold-ink underline-offset-4 hover:underline"
            >
              Conectar a conta de recebimentos
            </Link>
          ) : (
            <p className="mt-1 text-muted-foreground">Conclua o cadastro na Stripe acima.</p>
          )}
        </div>
      )}
    </div>
  );
}
