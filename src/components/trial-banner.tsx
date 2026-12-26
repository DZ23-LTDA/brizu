import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  accessMessage,
  DETALHE_DO_TESTE_ENCURTADO,
  fetchEntitlements,
  type Entitlements,
} from "@/lib/financeiro/entitlements";
import { logger } from "@/lib/infra/logger";

/** Com mais dias de teste do que isto, o aviso é lembrete; daqui para baixo, é urgente. */
const DIAS_DE_URGENCIA = 3;

/**
 * Estado da assinatura no topo do /admin.
 *
 * O que havia antes: o banner lia `shops.plan_status` e desistia com
 * `if (plan_status === "active") return null`. Como o DEFAULT da coluna é
 * 'active' para TODA loja, essa condição era verdadeira sempre — o banner nunca
 * aparecia, nem com o trial vencido. Era o único artefato de trial do produto,
 * e ele não renderizava.
 *
 * Agora a fonte é a mesma do banco (`dz23_plan_state`), então o que a tela diz é
 * exatamente o que a RLS aplica: TRIAL acabando, GRACE (pagamento atrasado) ou
 * RESTRICTED (modo de leitura).
 */
export function TrialBanner({
  shopId,
  podeEscolherPlano = false,
}: {
  shopId?: string | null;
  /** só a dona e a gerência escolhem plano; a recepção lê o aviso e pede à dona */
  podeEscolherPlano?: boolean;
}) {
  // O estado é da LOJA ativa (antes era a primeira loja de que a pessoa é dona,
  // mesmo com outra escolhida) e fica preso à loja que o leu: na troca A→B o
  // aviso da A some no mesmo render.
  const [lido, setLido] = useState<{ loja: string; ent: Entitlements | null } | null>(null);
  const ent = lido && lido.loja === shopId ? lido.ent : null;

  useEffect(() => {
    if (!shopId) return;
    let cancelled = false;
    fetchEntitlements(shopId)
      .then((e) => {
        if (!cancelled) setLido({ loja: shopId, ent: e });
      })
      // sem estado do plano não há aviso a dar; a falha não derruba o painel
      .catch((e) => logger.warn("[trial-banner] estado do plano indisponível", e));
    return () => {
      cancelled = true;
    };
  }, [shopId]);
  if (!ent) return null;

  const msg = accessMessage(ent);
  const endsAt = ent.state.trialEndsAt ? new Date(ent.state.trialEndsAt) : null;
  const daysLeft = endsAt
    ? Math.ceil((endsAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
    : null;

  // Sem aviso a dar: plano pago em dia, ou trial com folga.
  if (!msg && (ent.state.access !== "TRIAL" || daysLeft === null || daysLeft > 7)) return null;

  const severe = ent.state.access === "RESTRICTED";
  const title =
    msg?.title ?? `Seu período de teste termina em ${daysLeft} dia${daysLeft === 1 ? "" : "s"}.`;
  const detail =
    msg?.detail ??
    (ent.teste === "encurtado"
      ? DETALHE_DO_TESTE_ENCURTADO
      : "Assine um plano para continuar com tudo liberado quando o teste terminar. Seus dados ficam como estão.");

  // Lembrete, não urgência: teste com mais de 3 dias pela frente e nenhuma mensagem de acesso.
  // No celular o aviso inteiro ocupava a primeira tela de TODA página do painel, acima do título,
  // com um botão cheio disputando com a ação da tela. Como lembrete ele fica em uma faixa: o
  // título (que diz quantos dias faltam) e o atalho em contorno; a frase de detalhe aparece de md
  // para cima. Nos últimos 3 dias, no atraso e no modo de leitura, volta inteiro e com botão cheio.
  const lembrete = !msg && daysLeft !== null && daysLeft > DIAS_DE_URGENCIA;
  // a faixa de uma linha só cabe com o botão ao lado; o pedido à dona (recepção) vai embaixo
  const emLinha = lembrete && podeEscolherPlano;

  return (
    <div
      role="status"
      data-lembrete={lembrete || undefined}
      className={`mb-4 flex gap-3 rounded-lg border md:flex-row md:items-center md:justify-between md:p-4 ${
        emLinha ? "flex-row items-center justify-between p-3" : "flex-col p-4"
      } ${
        severe
          ? "border-destructive/50 bg-destructive/10"
          : "border-status-aviso/50 bg-status-aviso/10"
      }`}
    >
      <div className="flex min-w-0 items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          {lembrete ? (
            // lembrete no celular: o título curto cabe ao lado do botão em UMA linha (a frase inteira quebrava em
            // duas, ~65 px); o leitor de tela e md+ ficam com a frase completa, que é o nome do aviso
            <p className="text-sm font-semibold">
              <span className="sr-only md:not-sr-only">{title}</span>
              <span aria-hidden="true" className="md:hidden">
                Teste grátis: {daysLeft} dia{daysLeft === 1 ? "" : "s"}
              </span>
            </p>
          ) : (
            <p className="text-sm font-semibold">{title}</p>
          )}
          <p className={`text-sm text-muted-foreground ${lembrete ? "hidden md:block" : ""}`}>
            {detail}
          </p>
        </div>
      </div>
      {!podeEscolherPlano ? (
        // quem não escolhe plano (recepção) lê o aviso e pede à dona; sem botão de planos
        <p className="text-sm font-medium">
          {severe
            ? "Peça à dona da loja para escolher um plano."
            : "Peça à dona da loja para ver os planos."}
        </p>
      ) : (
        <Button asChild size="sm" variant={lembrete ? "outline" : "default"} className="shrink-0">
          <Link to="/planos">
            <CreditCard className="mr-2 h-4 w-4" aria-hidden="true" />
            {severe ? "Escolher um plano" : "Ver planos"}
          </Link>
        </Button>
      )}
    </div>
  );
}
