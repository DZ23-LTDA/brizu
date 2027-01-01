import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { Devolucao } from "@/lib/financeiro/devolver-no-cancelamento";
import { TEXTOS_DO_PAGO, type PagoDoAtendimento } from "@/lib/financeiro/pago-no-cancelamento";
import { pagoDoAtendimento } from "@/lib/financeiro/pago-no-cancelamento.functions";
import { previaDaFalta } from "@/lib/financeiro/revenue-protection.functions";
import { formatMoney } from "@/lib/comum/format";

export type AlvoDaFalta = {
  shopId: string;
  appointmentId: string;
  /** "Ana às 14:00 (Corte)" — só para a pessoa saber de qual atendimento se trata. */
  descricao: string;
};

type Previa =
  | { estado: "lendo" }
  | {
      estado: "pronta";
      percent: number;
      /** preço × política, antes de descontar o retido */
      valor: number;
      retido: number;
      /** o que ainda se cobra */
      amount: number;
      jaRegistrada: boolean;
    }
  | { estado: "indisponivel" };

type Pago =
  | { estado: "lendo" }
  | { estado: "pronto"; pago: PagoDoAtendimento | null }
  | { estado: "indisponivel" };

function textoSemRetido(p: { percent: number; amount: number; retido: number }): string {
  if (p.amount > 0)
    return `Cobrança prevista: ${formatMoney(p.amount)} (${p.percent}% do atendimento), feita depois pela gerência.`;
  const motivo =
    p.percent > 0
      ? `Sem cobrança: a política cobra ${p.percent}%, mas este atendimento está sem preço.`
      : "Sem cobrança: a política de faltas do estabelecimento não cobra este atendimento.";
  return p.retido > 0
    ? `${motivo} Os ${formatMoney(p.retido)} pagos online ficam com o estabelecimento.`
    : motivo;
}

/** A conta, quando há valor pago online: o que já ficou desconta da cobrança. */
function ContaDaFalta(p: { percent: number; valor: number; retido: number; amount: number }) {
  const linhas = [
    [`Valor da falta (${p.percent}% do atendimento)`, p.valor],
    ["Já pago online, fica com o estabelecimento", p.retido],
    ["A cobrar", p.amount],
  ] as const;
  return (
    <>
      <dl className="space-y-1">
        {linhas.map(([rotulo, valor], i) => (
          <div
            key={rotulo}
            className={
              i === 2 ? "flex justify-between gap-3 font-medium" : "flex justify-between gap-3"
            }
          >
            <dt>{rotulo}</dt>
            <dd className="shrink-0 tabular-nums">{formatMoney(valor)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2">
        {p.amount > 0
          ? "A cobrança é feita depois, pela gerência."
          : "O valor já pago cobre a falta: não há cobrança."}
      </p>
    </>
  );
}

/**
 * Confirmação de ação destrutiva: a MESMA caixa para marcar falta e para cancelar (A4-5), com o nome do
 * cliente e o horário no texto, o botão de perigo e o foco começando em "Voltar" (o Radix foca o
 * cancelamento da caixa, nunca a ação destrutiva).
 *
 * Confirmação de falta (F18): marcar falta deixa de ser um clique só. A prévia mostra o
 * que a política da loja vai cobrar, mas é SÓ INFORMATIVA: quem calcula e grava o valor é
 * o servidor (recordNoShow), e nada do que esta tela mostra é enviado.
 *
 * Cancelamento com valor pago online: a caixa diz quanto foi pago e pede a decisão. A dona ou
 * a sócia escolhe devolver ou manter; os demais leem que cancelar não devolve. O cancelamento só é
 * liberado depois da conferência (ou do aviso de que ela falhou).
 */
export function ConfirmarFalta({
  alvo,
  acao = "falta",
  onCancelar,
  onConfirmar,
}: {
  alvo: AlvoDaFalta | null;
  /** "falta" (padrão) mostra a prévia da cobrança; "cancelamento" confere o valor pago online */
  acao?: "falta" | "cancelamento";
  onCancelar: () => void;
  /** `devolucao` só vem quando a dona escolheu "Cancelar e devolver" */
  onConfirmar: (alvo: AlvoDaFalta, devolucao: Devolucao | null) => void;
}) {
  const lerPrevia = useServerFn(previaDaFalta);
  // a busca da prévia depende SÓ do atendimento (loja + id): se `useServerFn` ou o objeto
  // `alvo` mudarem de identidade a cada render, não pode virar um laço de requisições
  const lerPreviaRef = useRef(lerPrevia);
  useEffect(() => {
    lerPreviaRef.current = lerPrevia;
  }, [lerPrevia]);
  const lerPago = useServerFn(pagoDoAtendimento);
  const lerPagoRef = useRef(lerPago);
  useEffect(() => {
    lerPagoRef.current = lerPago;
  }, [lerPago]);
  const [pago, setPago] = useState<{ chave: string; valor: Pago } | null>(null);
  const [previa, setPrevia] = useState<{ chave: string; valor: Previa } | null>(null);
  const shopId = alvo?.shopId ?? null;
  const appointmentId = alvo?.appointmentId ?? null;
  const chave = shopId && appointmentId ? `${shopId}:${appointmentId}` : null;
  // fechou: esquece a prévia, para reabrir o mesmo atendimento não mostrar um valor velho
  if (!chave && previa) setPrevia(null);
  if (!chave && pago) setPago(null);

  useEffect(() => {
    // a prévia da cobrança é só da falta
    if (acao !== "falta" || !shopId || !appointmentId || !chave) return;
    let cancelado = false;
    setPrevia({ chave, valor: { estado: "lendo" } });
    lerPreviaRef
      .current({ data: { shopId, appointmentId } })
      .then((r) => {
        if (cancelado) return;
        setPrevia({
          chave,
          valor: r.ok
            ? {
                estado: "pronta",
                percent: r.percent,
                valor: r.valor,
                retido: r.retido,
                amount: r.amount,
                jaRegistrada: r.jaRegistrada,
              }
            : { estado: "indisponivel" },
        });
      })
      .catch(() => {
        if (!cancelado) setPrevia({ chave, valor: { estado: "indisponivel" } });
      });
    return () => {
      cancelado = true;
    };
  }, [shopId, appointmentId, chave, acao]);

  useEffect(() => {
    if (acao !== "cancelamento" || !shopId || !appointmentId || !chave) return;
    let cancelado = false;
    setPago({ chave, valor: { estado: "lendo" } });
    lerPagoRef
      .current({ data: { shopId, appointmentId } })
      .then((r) => {
        if (cancelado) return;
        setPago({
          chave,
          valor: r.ok ? { estado: "pronto", pago: r.pago } : { estado: "indisponivel" },
        });
      })
      .catch(() => {
        if (!cancelado) setPago({ chave, valor: { estado: "indisponivel" } });
      });
    return () => {
      cancelado = true;
    };
  }, [shopId, appointmentId, chave, acao]);

  const pagoAtual: Pago = pago && pago.chave === chave ? pago.valor : { estado: "lendo" };
  const valorPago = pagoAtual.estado === "pronto" ? pagoAtual.pago : null;
  const conferindo = acao === "cancelamento" && pagoAtual.estado === "lendo";
  const devolucao: Devolucao | null = valorPago?.pagamentoId
    ? { pagamentoId: valorPago.pagamentoId, saldoCentavos: valorPago.saldoCentavos }
    : null;
  const atual: Previa = previa && previa.chave === chave ? previa.valor : { estado: "lendo" };

  return (
    <AlertDialog open={alvo !== null} onOpenChange={(aberto) => !aberto && onCancelar()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {acao === "falta" ? "Marcar falta?" : "Cancelar este atendimento?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {acao === "falta"
              ? `${alvo?.descricao}. Depois, só a dona ou a gerência pode desfazer a falta.`
              : `${alvo?.descricao}. O horário volta a ficar livre.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {acao === "falta" ? (
          <div role="status" aria-live="polite" className="rounded-md border p-3 text-sm">
            {atual.estado === "lendo" && "Calculando a cobrança prevista…"}
            {atual.estado === "indisponivel" &&
              "Não foi possível calcular a prévia. O valor, se houver, é calculado pelo servidor ao registrar."}
            {atual.estado === "pronta" &&
              (atual.jaRegistrada ? (
                "Esta falta já está registrada para cobrança."
              ) : atual.retido > 0 && atual.valor > 0 ? (
                <ContaDaFalta {...atual} />
              ) : (
                textoSemRetido(atual)
              ))}
          </div>
        ) : (
          <div
            role="status"
            aria-live="polite"
            data-testid="pago-no-cancelamento"
            className={
              pagoAtual.estado === "pronto" && !valorPago
                ? "sr-only"
                : "rounded-md border p-3 text-sm"
            }
          >
            {pagoAtual.estado === "lendo" && TEXTOS_DO_PAGO.lendo}
            {pagoAtual.estado === "indisponivel" && TEXTOS_DO_PAGO.indisponivel}
            {valorPago &&
              (devolucao
                ? TEXTOS_DO_PAGO.pergunta(valorPago.saldoCentavos)
                : TEXTOS_DO_PAGO.soADonaDevolve(valorPago.saldoCentavos))}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Voltar</AlertDialogCancel>
          {acao === "cancelamento" && devolucao ? (
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => alvo && onConfirmar(alvo, devolucao)}
            >
              {TEXTOS_DO_PAGO.cancelarEDevolver}
            </AlertDialogAction>
          ) : null}
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            disabled={conferindo}
            onClick={() => alvo && onConfirmar(alvo, null)}
          >
            {acao === "falta"
              ? "Marcar falta"
              : devolucao
                ? TEXTOS_DO_PAGO.cancelarEManter
                : "Cancelar atendimento"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
