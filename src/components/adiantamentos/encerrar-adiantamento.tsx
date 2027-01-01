import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CampoDeReais } from "@/components/campo-de-reais";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatCents } from "@/lib/comum/format";
import { centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import {
  encerrarAdiantamento,
  SAIDAS_DO_ADIANTAMENTO,
  type SaidaDoAdiantamento,
  type AdiantamentosDoProfissional,
} from "@/lib/financeiro/adiantamentos";

/** O adiantamento que não vai sair de comissão: a pessoa devolveu, inteiro ou em parte, ou a dona encerra. Monte só enquanto aberto. */
export function EncerrarAdiantamento({
  loja,
  pessoa,
  onFechar,
  onMudou,
}: {
  loja: string;
  pessoa: AdiantamentosDoProfissional;
  onFechar: () => void;
  onMudou: () => void;
}) {
  // o saldo que a pessoa viu ao abrir: se mudar no banco, ele recusa
  const [saldo] = useState(pessoa.saldo_cents);
  const [saida, setSaida] = useState<SaidaDoAdiantamento | "">("");
  const [valor, setValor] = useState(centavosParaTexto(saldo));
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const devolveu = saida === "dinheiro" || saida === "outra";
  const centavos = devolveu ? centavosDoCampo(valor) : saldo;

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    if (!saida) return setErro("Escolha o que aconteceu.");
    if (centavos === null || !(centavos > 0 && centavos <= saldo)) {
      return setErro(`Informe um valor maior que zero, até ${formatCents(saldo)}.`);
    }
    if (!motivo.trim()) return setErro("Escreva o motivo.");
    setErro(null);
    setEnviando(true);
    const recusa = await encerrarAdiantamento(loja, {
      profissional: pessoa.profissional_id,
      saida,
      centavos,
      saldo,
      motivo: motivo.trim(),
    });
    setEnviando(false);
    onMudou();
    if (recusa) return setErro(recusa);
    toast.success(devolveu ? "Devolução registrada." : "Adiantamento encerrado.");
    onFechar();
  }

  return (
    <Dialog open onOpenChange={(abrir) => !abrir && !enviando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Encerrar o que falta</DialogTitle>
          <DialogDescription>
            {pessoa.nome} ainda tem {formatCents(saldo)} de adiantamento em aberto. Depois de
            registrar, não dá para desfazer.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => void enviar(e)}>
          <fieldset disabled={enviando}>
            <legend className="mb-1 text-sm font-medium">O que aconteceu</legend>
            {SAIDAS_DO_ADIANTAMENTO.map((s) => (
              <label key={s.id} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="saida-do-adiantamento"
                  value={s.id}
                  checked={saida === s.id}
                  onChange={() => setSaida(s.id)}
                  className="h-4 w-4 accent-primary"
                />
                {s.rotulo}
              </label>
            ))}
            {saida ? (
              <p className="text-xs text-muted-foreground">
                {SAIDAS_DO_ADIANTAMENTO.find((s) => s.id === saida)?.explica}
              </p>
            ) : null}
          </fieldset>
          {devolveu ? (
            <div className="space-y-1.5">
              <Label htmlFor="valor-devolvido">Valor devolvido (R$)</Label>
              <CampoDeReais
                id="valor-devolvido"
                value={valor}
                onValueChange={setValor}
                maxCentavos={saldo}
                disabled={enviando}
              />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="motivo-de-encerrar">Motivo (o profissional vê)</Label>
            <Textarea
              id="motivo-de-encerrar"
              value={motivo}
              maxLength={300}
              disabled={enviando}
              onChange={(e) => setMotivo(e.target.value)}
            />
          </div>
          {erro ? (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={enviando} onClick={onFechar}>
              Voltar
            </Button>
            <Button type="submit" disabled={enviando} aria-busy={enviando}>
              {enviando ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              Registrar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
