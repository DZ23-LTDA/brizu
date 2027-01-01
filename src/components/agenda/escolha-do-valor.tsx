import { useId, useRef, useState } from "react";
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
import type { EscolhaDoValor as Escolha, TrocaDeValor } from "@/lib/agenda/troca-de-valor";
import { precoDoAtendimento, textoDoPreco } from "@/lib/agenda/valor-do-servico";
import { formatMoney } from "@/lib/comum/format";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * A pergunta do valor ao trocar o profissional ou o serviço: manter o combinado (padrão) ou usar o novo. Montado = aberto:
 * quem usa só o monta enquanto há uma troca esperando resposta.
 */
export function EscolhaDoValor({
  troca,
  motivo,
  recusaDoNovo,
  onCancelar,
  onConfirmar,
}: {
  troca: TrocaDeValor;
  /** o que mudou, em uma frase: "Cris atende este serviço com outro valor ou duração." */
  motivo: string;
  /** por que o valor novo não pode ser usado; sem ela, o que passa do novo só é avisado */
  recusaDoNovo?: (troca: TrocaDeValor) => string | null;
  onCancelar: () => void;
  onConfirmar: (escolha: Escolha) => void;
}) {
  const doRamo = useTextoDoRamo();
  const grupo = useId();
  const [valor, setValor] = useState<Escolha["valor"]>("manter");
  // o botão de confirmar do Radix também fecha o diálogo: esse fechamento não é um cancelamento
  const confirmou = useRef(false);

  const usar = valor === "usar";
  const fixo = troca.tipo_novo === "fixo";
  const devolver = usar && fixo ? troca.pago - troca.valor_novo : 0;
  const recusa = usar ? (recusaDoNovo?.(troca) ?? null) : null;
  const opcoes = [
    {
      valor: "manter",
      texto: `Manter ${precoDoAtendimento({ price: troca.valor_atual, preco_a_confirmar: troca.atual_a_confirmar })}`,
      detalhe: doRamo("O combinado com o cliente"),
    },
    {
      valor: "usar",
      texto: `Usar ${textoDoPreco(troca.valor_novo, troca.tipo_novo)}`,
      detalhe: fixo ? "O valor novo" : "O valor final fica por confirmar",
    },
  ] as const;

  return (
    <AlertDialog
      open
      onOpenChange={(abrir) => {
        if (!abrir && !confirmou.current) onCancelar();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {troca.muda_valor ? "Qual valor vale?" : "Confirme a troca"}
          </AlertDialogTitle>
          <AlertDialogDescription>{motivo}</AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-3 text-sm">
          {troca.muda_valor && (
            <fieldset className="space-y-2">
              <legend className="sr-only">Valor do atendimento</legend>
              {opcoes.map((o) => (
                <label
                  key={o.valor}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-border p-3 has-[:checked]:border-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                >
                  <input
                    type="radio"
                    name={grupo}
                    value={o.valor}
                    checked={valor === o.valor}
                    onChange={() => setValor(o.valor)}
                    className="h-4 w-4 accent-primary"
                  />
                  <span>
                    <span className="block font-medium">{o.texto}</span>
                    <span className="block text-muted-foreground">{o.detalhe}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {troca.muda_minutos && (
            <p>
              O atendimento passa de {troca.minutos_atual} para {troca.minutos_novo} minutos.
            </p>
          )}
          <div role="status" className="space-y-1">
            {recusa && <p className="text-destructive">{doRamo(recusa)}</p>}
            {usar && !recusa && (troca.valor_novo > troca.valor_atual || !fixo) && (
              <p>{doRamo("Combine o valor com o cliente antes de confirmar.")}</p>
            )}
            {usar && !recusa && troca.pago > 0 && devolver <= 0 && (
              <p>
                {doRamo(
                  `O cliente já pagou ${formatMoney(troca.pago)}, que será abatido do valor final.`,
                )}
              </p>
            )}
            {!recusa && devolver > 0 && (
              <p>
                {doRamo(
                  `O cliente já pagou ${formatMoney(troca.pago)}. Há ${formatMoney(devolver)} a devolver. A devolução não é automática.`,
                )}
              </p>
            )}
          </div>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel>Voltar</AlertDialogCancel>
          <AlertDialogAction
            disabled={recusa !== null}
            onClick={() => {
              confirmou.current = true;
              onConfirmar({ valor, visto: troca });
            }}
          >
            Confirmar troca
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
