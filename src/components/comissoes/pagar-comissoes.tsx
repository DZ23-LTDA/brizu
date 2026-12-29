import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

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
import { useChaveDeIntencao } from "@/hooks/use-chave-de-intencao";
import { formatCents } from "@/lib/comum/format";
import { centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import {
  FORMAS_DE_PAGAR,
  type ComissoesPagas,
  type FormaDePagar,
  type PagamentoDeComissoes,
} from "@/lib/financeiro/pagar-comissoes";
import { descontoProposto, TEXTOS_DO_ADIANTAMENTO } from "@/lib/financeiro/adiantamentos";

/**
 * Pagar comissão: o desconto do adiantamento vem inteiro, e a dona pode diminuir; o que sobra é entregue, na forma que ela escolher.
 * Monte só enquanto aberto: cada abertura é uma intenção, e repetir a mesma não paga outra vez.
 */
export function PagarComissoes({
  pagamento: p,
  aMao,
  temDevolvida,
  onFechar,
  onPagar,
}: {
  pagamento: PagamentoDeComissoes;
  /** despesas de comissão já lançadas à mão no mês; nulo quando não deu para ler */
  aMao: ComissoesPagas["a_mao"] | null;
  /** no saldo há comissão de serviço devolvido, que já foi despesa quando foi paga */
  temDevolvida: boolean;
  onFechar: () => void;
  /** quem chama avisa e fecha quando paga; devolve a frase quando dá para tentar de novo aqui */
  onPagar: (escolha: {
    desconto: number;
    forma: FormaDePagar | null;
    chave: string;
  }) => Promise<string | null>;
}) {
  const saldo = p.saldo ?? 0;
  const maximo = descontoProposto(saldo, p.total);
  const [texto, setTexto] = useState(centavosParaTexto(maximo));
  const [forma, setForma] = useState<FormaDePagar | "">("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const chave = useChaveDeIntencao();
  // vazio é nenhum desconto
  const lido = maximo > 0 ? (centavosDoCampo(texto) ?? 0) : 0;
  const desconto = lido >= 0 && lido <= maximo ? lido : null;
  const entregar = desconto === null ? null : p.total - desconto;

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (enviando || desconto === null) return;
    if (entregar !== 0 && !forma) return setErro("Escolha a forma.");
    setErro(null);
    setEnviando(true);
    const recusa = await onPagar({
      desconto,
      forma: entregar === 0 ? null : forma || null,
      chave: chave.atual(),
    });
    setEnviando(false);
    setErro(recusa);
  }
  /** Mudar a escolha é outro pedido: a chave do anterior não vale para ele. */
  function mudar(acao: () => void) {
    chave.nova();
    setErro(null);
    acao();
  }

  const linha = "flex justify-between gap-3";
  return (
    <Dialog open onOpenChange={(abrir) => !abrir && !enviando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Pagar {p.nome}</DialogTitle>
          <DialogDescription>
            {p.quantidade === 1 ? "1 comissão vai" : `${p.quantidade} comissões vão`} constar como
            paga{p.quantidade === 1 ? "" : "s"}, e {formatCents(p.total)} entram nas despesas de
            hoje, em Comissões
            {temDevolvida ? ", menos o que for descontado de serviço devolvido" : ""}.{p.avisos}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => void enviar(e)}>
          {maximo > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="desconto-do-adiantamento">
                Descontar do {temDevolvida ? "saldo" : "adiantamento"} (R$)
              </Label>
              <CampoDeReais
                id="desconto-do-adiantamento"
                value={texto}
                onValueChange={(v) => mudar(() => setTexto(v))}
                maxCentavos={maximo}
                disabled={enviando}
              />
            </div>
          ) : null}
          <dl className="space-y-1 text-sm tabular-nums">
            {maximo > 0 ? (
              <>
                <div className={linha}>
                  <dt>Comissões</dt>
                  <dd>{formatCents(p.total)}</dd>
                </div>
                <div className={linha}>
                  <dt>Desconto</dt>
                  <dd>{desconto === null ? "—" : formatCents(desconto)}</dd>
                </div>
              </>
            ) : null}
            <div
              className={`${linha} text-base font-semibold ${maximo > 0 ? "border-t pt-1" : ""}`}
            >
              <dt>A entregar</dt>
              <dd>{entregar === null ? "—" : formatCents(entregar)}</dd>
            </div>
            {maximo > 0 ? (
              <div className={`${linha} text-muted-foreground`}>
                <dt>{temDevolvida ? "Saldo" : "Adiantamento"} que fica para a próxima</dt>
                <dd>{desconto === null ? "—" : formatCents(saldo - desconto)}</dd>
              </div>
            ) : null}
          </dl>
          {entregar === 0 ? null : (
            <fieldset disabled={enviando}>
              <legend className="mb-1 text-sm font-medium">Forma</legend>
              <div className="flex flex-wrap gap-x-5">
                {FORMAS_DE_PAGAR.map((f) => (
                  <label key={f} className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="forma-de-pagar"
                      value={f}
                      checked={forma === f}
                      onChange={() => mudar(() => setForma(f))}
                      className="h-4 w-4 accent-primary"
                    />
                    {rotuloMetodoPagamento(f)}
                  </label>
                ))}
              </div>
              {forma ? (
                <p className="text-xs text-muted-foreground">
                  {forma === "cash"
                    ? `Sai do caixa aberto agora. ${TEXTOS_DO_ADIANTAMENTO.dinheiro}`
                    : TEXTOS_DO_ADIANTAMENTO.outras}
                </p>
              ) : null}
            </fieldset>
          )}
          {p.saldo === null ? (
            <p className="text-xs text-status-aviso-fg">
              Não deu para ler os adiantamentos. Nenhum será descontado; o saldo fica para a
              próxima.
            </p>
          ) : null}
          {aMao && aMao.quantidade > 0 ? (
            <p role="status" className="text-xs text-status-aviso-fg">
              Neste mês já há{" "}
              {aMao.quantidade === 1
                ? "1 despesa de comissão lançada"
                : `${aMao.quantidade} despesas de comissão lançadas`}{" "}
              à mão, no total de {formatCents(aMao.total_cents)}. Se for este mesmo pagamento, ele
              vai contar duas vezes.
            </p>
          ) : null}
          {erro ? (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={enviando} onClick={onFechar}>
              Voltar
            </Button>
            <Button type="submit" disabled={enviando || desconto === null} aria-busy={enviando}>
              {enviando ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              Registrar pagamento
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
