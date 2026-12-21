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
  | { estado: "pronta"; percent: number; amount: number; jaRegistrada: boolean }
  | { estado: "indisponivel" };

/**
 * Confirmação de ação destrutiva: a MESMA caixa para marcar falta e para cancelar (A4-5), com o nome do
 * cliente e o horário no texto, o botão de perigo e o foco começando em "Voltar" (o Radix foca o
 * cancelamento da caixa, nunca a ação destrutiva).
 *
 * Confirmação de falta (F18): marcar falta deixa de ser um clique só. A prévia mostra o
 * que a política da loja vai cobrar, mas é SÓ INFORMATIVA: quem calcula e grava o valor é
 * o servidor (recordNoShow), e nada do que esta tela mostra é enviado.
 */
export function ConfirmarFalta({
  alvo,
  acao = "falta",
  onCancelar,
  onConfirmar,
}: {
  alvo: AlvoDaFalta | null;
  /** "falta" (padrão) mostra a prévia da cobrança; "cancelamento" é só a pergunta */
  acao?: "falta" | "cancelamento";
  onCancelar: () => void;
  onConfirmar: (alvo: AlvoDaFalta) => void;
}) {
  const lerPrevia = useServerFn(previaDaFalta);
  // a busca da prévia depende SÓ do atendimento (loja + id): se `useServerFn` ou o objeto
  // `alvo` mudarem de identidade a cada render, não pode virar um laço de requisições
  const lerPreviaRef = useRef(lerPrevia);
  useEffect(() => {
    lerPreviaRef.current = lerPrevia;
  }, [lerPrevia]);
  const [previa, setPrevia] = useState<{ chave: string; valor: Previa } | null>(null);
  const shopId = alvo?.shopId ?? null;
  const appointmentId = alvo?.appointmentId ?? null;
  const chave = shopId && appointmentId ? `${shopId}:${appointmentId}` : null;
  // fechou: esquece a prévia, para reabrir o mesmo atendimento não mostrar um valor velho
  if (!chave && previa) setPrevia(null);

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
              (atual.jaRegistrada
                ? "Esta falta já está registrada para cobrança."
                : atual.amount > 0
                  ? `Cobrança prevista: ${formatMoney(atual.amount)} (${atual.percent}% do atendimento), feita depois pela gerência.`
                  : atual.percent > 0
                    ? `Sem cobrança: a política cobra ${atual.percent}%, mas este atendimento está sem preço.`
                    : "Sem cobrança: a política de faltas da loja não cobra este atendimento.")}
          </div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Voltar</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => alvo && onConfirmar(alvo)}
          >
            {acao === "falta" ? "Marcar falta" : "Cancelar atendimento"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
