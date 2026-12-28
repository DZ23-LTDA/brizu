import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CreditCard, MessageCircle } from "lucide-react";
import { FraseDoPlanoNoApp } from "@/components/app-nativo/aviso-planos-no-app";
import { Button } from "@/components/ui/button";
import { diasCivis, fusoValido } from "@/lib/comum/datetime";
import { linkWhatsappHumano } from "@/lib/atendimento/whatsapp-humano";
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
  fuso,
  podeEscolherPlano = false,
}: {
  shopId?: string | null;
  /** o do estabelecimento */
  fuso: string;
  /** só a dona e a gerência escolhem plano; a recepção lê o aviso e fala com a pessoa responsável */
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
  // dias do calendário do estabelecimento, a mesma conta do e-mail (lembretes-do-teste.server.ts)
  const daysLeft = endsAt ? diasCivis(new Date(), endsAt, fusoValido(fuso)) : null;

  // Sem aviso a dar: plano pago em dia, ou trial com folga.
  if (!msg && (ent.state.access !== "TRIAL" || daysLeft === null || daysLeft > 7)) return null;

  const severe = ent.state.access === "RESTRICTED";
  const title =
    msg?.title ??
    `Seu teste termina ${daysLeft === 0 ? "hoje" : daysLeft === 1 ? "amanhã" : `em ${daysLeft} dias`}`;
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
                Teste grátis: {daysLeft} dias
              </span>
            </p>
          ) : (
            <p className="text-sm font-semibold">{title}</p>
          )}
          <div className={`text-sm text-muted-foreground ${lembrete ? "hidden md:block" : ""}`}>
            <p className="so-web">{detail}</p>
            <p className="so-app">
              {ent.state.access === "GRACE"
                ? "A agenda continua no painel, mas o agendamento online está pausado."
                : `${ent.teste === "encurtado" ? "Revisamos o período de teste deste estabelecimento. " : ""}Seus dados continuam guardados.`}{" "}
              {podeEscolherPlano && <FraseDoPlanoNoApp />}
            </p>
          </div>
        </div>
      </div>
      {!podeEscolherPlano ? (
        // quem não escolhe plano (recepção) lê o aviso; sem botão de planos
        <p className="text-sm font-medium">
          Fale com a pessoa responsável pelo estabelecimento sobre o plano.
        </p>
      ) : (
        <>
          {/* o CSS esconde este atalho no aplicativo (src/styles.css) */}
          <Button asChild size="sm" variant={lembrete ? "outline" : "default"} className="shrink-0">
            <Link to="/planos">
              <CreditCard className="mr-2 h-4 w-4" aria-hidden="true" />
              {severe ? "Escolher um plano" : "Ver planos"}
            </Link>
          </Button>
          {!lembrete && (
            <div className="so-app shrink-0">
              <div className="flex flex-wrap gap-2">
                <Button asChild size="sm">
                  <Link to="/admin/assinaturas" hash="o-que-continua">
                    Ver o que continua funcionando
                  </Link>
                </Button>
                <Button asChild size="sm" variant="outline">
                  <a
                    href={linkWhatsappHumano("assinatura")}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />
                    Falar com o suporte
                  </a>
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
