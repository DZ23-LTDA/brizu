import { useId, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmarPrecoDoAtendimento } from "@/lib/financeiro/consumption.functions";
import {
  lerValorDigitado,
  mensagemDoValorFinal,
  type AlvoDoValorFinal,
} from "@/lib/agenda/valor-final";
import { formatMoney } from "@/lib/comum/format";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/**
 * O valor final de um serviço "a partir de" ou "a combinar", pedido na hora de concluir: a receita,
 * a comissão e os pontos saem dele. Quem confere o valor e o acesso é o banco. Monte com
 * `key={alvo.appointmentId}`: cada atendimento começa com o próprio valor.
 */
export function FixarValorFinal({
  alvo,
  onFechar,
  onFixado,
}: {
  alvo: AlvoDoValorFinal;
  onFechar: () => void;
  /** o valor foi gravado; `concluir` diz se a pessoa pediu para concluir junto */
  onFixado: (alvo: AlvoDoValorFinal, concluir: boolean) => void;
}) {
  const id = useId();
  const doRamo = useTextoDoRamo();
  const confirmar = useServerFn(confirmarPrecoDoAtendimento);
  const [texto, setTexto] = useState(
    alvo.anunciado > 0 ? alvo.anunciado.toFixed(2).replace(".", ",") : "",
  );
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function enviar(concluir: boolean) {
    if (enviando) return;
    const preco = lerValorDigitado(texto);
    if (preco === null) {
      setErro("Digite o valor em reais, por exemplo 150,00. Para cortesia, digite 0.");
      return;
    }
    setErro(null);
    setEnviando(true);
    try {
      const r = await confirmar({
        data: { shopId: alvo.shopId, appointmentId: alvo.appointmentId, preco },
      });
      if (r.ok) onFixado(alvo, concluir);
      else setErro(mensagemDoValorFinal(r.code, r.preco));
    } catch (e) {
      logger.error("[valor final] gravação falhou", resumoDoErro(e));
      toast.error("Não foi possível gravar o valor. Confira a conexão e tente de novo.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !enviando && onFechar()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void enviar(true);
          }}
        >
          <DialogHeader>
            <DialogTitle>Qual foi o valor final?</DialogTitle>
            <DialogDescription>
              {alvo.descricao}.{" "}
              {alvo.anunciado > 0
                ? doRamo`O cliente viu "a partir de ${formatMoney(alvo.anunciado)}".`
                : "O preço ficou a combinar."}{" "}
              Depois de gravado, o valor não muda.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={id}>Valor final (R$)</Label>
            <Input
              id={id}
              inputMode="decimal"
              autoComplete="off"
              value={texto}
              readOnly={enviando}
              onChange={(e) => setTexto(e.target.value)}
              aria-invalid={erro ? true : undefined}
              aria-describedby={erro ? `${id}-erro` : undefined}
            />
            {erro && (
              <p id={`${id}-erro`} role="alert" className="text-sm text-destructive">
                {erro}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={enviando} onClick={onFechar}>
              Voltar
            </Button>
            {/* para dar um desconto de fidelidade antes de concluir */}
            <Button
              type="button"
              variant="outline"
              disabled={enviando}
              onClick={() => void enviar(false)}
            >
              Só gravar o valor
            </Button>
            <Button type="submit" disabled={enviando}>
              Gravar e concluir
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
