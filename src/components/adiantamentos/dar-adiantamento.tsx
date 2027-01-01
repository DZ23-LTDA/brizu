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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useChaveDeIntencao } from "@/hooks/use-chave-de-intencao";
import { formatCents } from "@/lib/comum/format";
import { centavosDoCampo } from "@/lib/financeiro/dinheiro";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import {
  darAdiantamento,
  FORMAS_DO_ADIANTAMENTO,
  MAXIMO_DO_ADIANTAMENTO,
  TEXTOS_DO_ADIANTAMENTO,
  type FormaDoAdiantamento,
  type AdiantamentosDoProfissional,
} from "@/lib/financeiro/adiantamentos";

/** Dar um adiantamento. Monte só enquanto aberto: cada abertura é uma intenção, e dois toques registram um adiantamento só. */
export function DarAdiantamento({
  loja,
  equipe,
  onFechar,
  onMudou,
}: {
  loja: string;
  equipe: AdiantamentosDoProfissional[];
  onFechar: () => void;
  onMudou: () => void;
}) {
  const [profissional, setProfissional] = useState("");
  const [valor, setValor] = useState("");
  const [forma, setForma] = useState<FormaDoAdiantamento | "">("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const chave = useChaveDeIntencao();

  const pessoa = equipe.find((p) => p.profissional_id === profissional);
  const centavos = centavosDoCampo(valor);
  const valido = centavos !== null && centavos > 0 && centavos <= MAXIMO_DO_ADIANTAMENTO;
  const passa = !!pessoa && valido && pessoa.saldo_cents + centavos > pessoa.pendente_cents;

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    if (!pessoa) return setErro("Escolha o profissional.");
    if (!valido) return setErro("Informe o valor do adiantamento, no formato 1.234,56.");
    if (!forma) return setErro("Escolha a forma.");
    setErro(null);
    setEnviando(true);
    const recusa = await darAdiantamento(loja, {
      profissional,
      centavos,
      forma,
      chave: chave.atual(),
    });
    setEnviando(false);
    onMudou();
    if (recusa) return setErro(recusa);
    toast.success("Adiantamento registrado.");
    onFechar();
  }

  return (
    <Dialog open onOpenChange={(abrir) => !abrir && !enviando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Dar adiantamento</DialogTitle>
          <DialogDescription>
            Comissão paga antes. O valor aparece para descontar quando você pagar.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => void enviar(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="adiantamento-profissional">Profissional</Label>
            <Select value={profissional} onValueChange={setProfissional} disabled={enviando}>
              <SelectTrigger id="adiantamento-profissional">
                <SelectValue placeholder="Escolha" />
              </SelectTrigger>
              <SelectContent>
                {equipe
                  .filter((p) => p.na_equipe)
                  .map((p) => (
                    <SelectItem key={p.profissional_id} value={p.profissional_id}>
                      {p.nome}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {pessoa ? (
              <p className="text-xs text-muted-foreground">
                Comissão pendente: {formatCents(pessoa.pendente_cents)}. Adiantamento a descontar:{" "}
                {formatCents(pessoa.saldo_cents)}.
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adiantamento-valor">Valor (R$)</Label>
            <CampoDeReais
              id="adiantamento-valor"
              value={valor}
              onValueChange={setValor}
              maxCentavos={MAXIMO_DO_ADIANTAMENTO}
              disabled={enviando}
            />
            {passa ? (
              <p role="status" className="text-xs text-status-aviso-fg">
                {TEXTOS_DO_ADIANTAMENTO.passaDaComissao}
              </p>
            ) : null}
          </div>
          <fieldset disabled={enviando}>
            <legend className="mb-1 text-sm font-medium">Forma</legend>
            <div className="flex flex-wrap gap-x-5">
              {FORMAS_DO_ADIANTAMENTO.map((f) => (
                <label key={f} className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="forma-do-adiantamento"
                    value={f}
                    checked={forma === f}
                    onChange={() => setForma(f)}
                    className="h-4 w-4 accent-primary"
                  />
                  {rotuloMetodoPagamento(f)}
                </label>
              ))}
            </div>
            {forma ? (
              <p className="text-xs text-muted-foreground">
                {forma === "cash" ? TEXTOS_DO_ADIANTAMENTO.dinheiro : TEXTOS_DO_ADIANTAMENTO.outras}
              </p>
            ) : null}
          </fieldset>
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
              Registrar adiantamento
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
