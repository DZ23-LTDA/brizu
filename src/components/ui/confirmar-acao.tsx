import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export type ConfirmarAcaoProps = {
  aberto: boolean;
  /** Cancelar, Escape ou clique fora; também chamado depois que a ação deu certo. */
  onFechar: () => void;
  titulo: string;
  /** Diz O QUE vai acontecer e com QUEM (nome, valor, data), não só "tem certeza?". */
  descricao: ReactNode;
  rotuloConfirmar: string;
  rotuloCancelar?: string;
  /** Padrão: ação que apaga, cancela ou paga (botão vermelho). */
  destrutiva?: boolean;
  /**
   * A ação de verdade. Se der erro (throw ou promessa recusada), o diálogo continua aberto
   * com a mensagem e a pessoa pode tentar de novo ou cancelar; se der certo, o diálogo fecha.
   */
  onConfirmar: () => void | Promise<unknown>;
  /**
   * Texto do erro mostrado no diálogo. Padrão: a frase do ErroComMensagemPronta, ou a das telas internas
   * (mensagemDeErroParaTela) para qualquer outro erro.
   */
  mensagemDoErro?: (erro: unknown) => string;
};

/**
 * Confirmação de uma ação que não se desfaz com facilidade, no lugar do `confirm()` do
 * navegador (que não tem o visual do app, não diz o que vai acontecer e não mostra o erro).
 * O foco abre no Cancelar (o AlertDialog do Radix faz isso), Escape cancela, e enquanto a
 * ação roda o botão fica desabilitado: um segundo clique não dispara a ação de novo.
 */
export function ConfirmarAcao({
  aberto,
  onFechar,
  titulo,
  descricao,
  rotuloConfirmar,
  rotuloCancelar = "Cancelar",
  destrutiva = true,
  onConfirmar,
  mensagemDoErro = (e) =>
    e instanceof ErroComMensagemPronta ? e.message : mensagemDeErroParaTela(e),
}: ConfirmarAcaoProps) {
  const [confirmando, setConfirmando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  // número da execução em andamento: se o pai fecha o diálogo (ex.: troca de loja) antes da ação
  // terminar, o resultado dela não mexe no diálogo que for aberto depois
  const execucao = useRef(0);

  useEffect(() => {
    if (!aberto) {
      execucao.current += 1;
      setErro(null);
      setConfirmando(false);
    }
  }, [aberto]);

  async function confirmar() {
    if (confirmando) return;
    const minha = ++execucao.current;
    setConfirmando(true);
    setErro(null);
    try {
      await onConfirmar();
    } catch (e) {
      if (minha !== execucao.current) return;
      // destrava o diálogo antes de montar a mensagem: um formatador que falhe não pode deixá-lo preso
      setConfirmando(false);
      try {
        setErro(mensagemDoErro(e));
      } catch {
        setErro("Não foi possível concluir. Tente de novo.");
      }
      return;
    }
    if (minha !== execucao.current) return;
    setConfirmando(false);
    onFechar();
  }

  return (
    <AlertDialog
      open={aberto}
      onOpenChange={(abrir) => {
        // enquanto a ação roda, nada fecha o diálogo (Escape e clique fora incluídos)
        if (!abrir && !confirmando) onFechar();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{titulo}</AlertDialogTitle>
          <AlertDialogDescription>{descricao}</AlertDialogDescription>
        </AlertDialogHeader>
        {erro && (
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={confirmando}>{rotuloCancelar}</AlertDialogCancel>
          <Button
            variant={destrutiva ? "destructive" : "default"}
            disabled={confirmando}
            aria-busy={confirmando}
            onClick={() => void confirmar()}
          >
            {confirmando && <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />}
            {rotuloConfirmar}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
