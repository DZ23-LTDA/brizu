import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { EditorDeFormas } from "@/components/comandas/editor-de-formas";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatCents, formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { lerDevolucoes } from "@/lib/financeiro/devolver-no-balcao";
import { centavosParaTexto } from "@/lib/financeiro/dinheiro";
import {
  corrigirFormas,
  formasDasPartes,
  POR_QUE_NAO_CORRIGE,
  type Formas,
  type Parte,
} from "@/lib/financeiro/formas-de-pagamento";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

const porExtenso = (formas: Formas) =>
  Object.entries(formas)
    .map(([forma, centavos]) => `${rotuloMetodoPagamento(forma)} ${formatCents(centavos)}`)
    .join(", ");

/**
 * Quanto entrou por cada forma na comanda fechada, e "Corrigir a forma" (migração 20261124003465). Até quando se
 * corrige, e quem vê as correções: tudo vem do banco, na mesma leitura das devoluções.
 */
export function FormasDaComanda({
  shopId,
  comandaId,
  fuso,
  acesso,
  aoMudar,
}: {
  shopId: string;
  comandaId: string;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** pessoa e papel de quem lê: entra na chave do cache */
  acesso: string;
  aoMudar: () => void;
}) {
  const qc = useQueryClient();
  // a mesma chave de DevolucoesDaComanda: uma leitura serve às duas, e é ela quem mostra o erro com "Tentar de novo"
  const chaveDoCache = ["comanda-devolucoes", shopId, comandaId, acesso];
  const leitura = useQuery({ queryKey: chaveDoCache, queryFn: () => lerDevolucoes(comandaId) });
  const [partes, setPartes] = useState<Parte[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  if (!leitura.data || leitura.data.formas.length === 0) return null;
  const { formas, naoCorrige, correcoes } = leitura.data;
  const total = formas.reduce((soma, f) => soma + f.centavos, 0);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (enviando || !partes) return;
    const lidas = formasDasPartes(partes, total);
    if ("erro" in lidas) return setErro(lidas.erro);
    setErro(null);
    setEnviando(true);
    const r = await corrigirFormas(comandaId, lidas.formas);
    setEnviando(false);
    void qc.invalidateQueries({ queryKey: chaveDoCache });
    if (!r.ok) return setErro(r.mensagem);
    setPartes(null);
    toast.success("Forma de pagamento corrigida.");
    aoMudar();
  }

  return (
    <section aria-label="Formas de pagamento" className="space-y-3 border-t pt-4">
      <h3 className="text-sm font-medium">Recebido no local</h3>
      <ul aria-label="Recebido no local" className="space-y-1 text-sm">
        {formas.map((f) => (
          <li key={f.forma} className="flex justify-between gap-4">
            <span>{rotuloMetodoPagamento(f.forma)}</span>
            <span className="tabular-nums">{formatCents(f.centavos)}</span>
          </li>
        ))}
      </ul>
      {naoCorrige ? (
        <p className="text-xs text-muted-foreground">{POR_QUE_NAO_CORRIGE[naoCorrige]}</p>
      ) : (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setErro(null);
            setPartes(
              formas.map((f) => ({ forma: f.forma, valor: centavosParaTexto(f.centavos) })),
            );
          }}
        >
          Corrigir a forma
        </Button>
      )}
      {correcoes.length > 0 ? (
        <ul aria-label="Correções da forma" className="divide-y text-xs text-muted-foreground">
          {correcoes.map((c) => (
            <li key={c.feitaEm} className="space-y-1 py-2 [overflow-wrap:anywhere]">
              <p>
                Corrigida por {c.feitaPor ?? "pessoa sem nome no cadastro"},{" "}
                {formatDateBR(c.feitaEm, fuso)} às {formatTimeBR(c.feitaEm, fuso)}
              </p>
              <p>Antes: {porExtenso(c.antes)}</p>
              <p>Depois: {porExtenso(c.depois)}</p>
            </li>
          ))}
        </ul>
      ) : null}

      <Dialog open={partes !== null} onOpenChange={(v) => !v && !enviando && setPartes(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Corrigir a forma de pagamento</DialogTitle>
            <DialogDescription>
              O total recebido no local continua {formatCents(total)}. A troca fica registrada com o
              seu nome.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={(e) => void salvar(e)} noValidate>
            <EditorDeFormas
              id="corrigir"
              partes={partes ?? []}
              onPartes={setPartes}
              falta={total}
              disabled={enviando}
            />
            {erro ? (
              <p role="alert" className="text-sm text-destructive">
                {erro}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={enviando}
                onClick={() => setPartes(null)}
              >
                Voltar
              </Button>
              <Button type="submit" disabled={enviando} aria-busy={enviando}>
                {enviando ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : null}
                Salvar a forma
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
