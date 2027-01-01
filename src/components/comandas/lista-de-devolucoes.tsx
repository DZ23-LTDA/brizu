import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { formatCents, formatDateBR, formatTimeBR } from "@/lib/comum/format";
import {
  desfazerDevolucao,
  TEXTOS_DA_DEVOLUCAO,
  type Devolucao,
} from "@/lib/financeiro/devolver-no-balcao";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

/** As devoluções de uma venda (comanda ou pacote), com quem fez, quem desfez e o desfazer, para quem devolve. */
export function ListaDeDevolucoes({
  devolucoes,
  podeDevolver,
  fuso,
  aoDesfazer,
  avisoAoDesfazer = "",
}: {
  devolucoes: Devolucao[];
  podeDevolver: boolean;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  aoDesfazer: () => void;
  /** o que mais muda ao desfazer, além do dinheiro */
  avisoAoDesfazer?: string;
}) {
  const doRamo = useTextoDoRamo();
  const [desfazendo, setDesfazendo] = useState<Devolucao | null>(null);
  if (devolucoes.length === 0) return null;
  return (
    <>
      <h3 className="text-sm font-medium">{doRamo("Devoluções ao cliente")}</h3>
      <ul className="divide-y">
        {devolucoes.map((d) => (
          <li key={d.id} className="flex items-start justify-between gap-3 py-3 text-sm">
            <div className="min-w-0 space-y-1">
              <p className="font-medium [overflow-wrap:anywhere]">
                {d.motivo ?? doRamo("Motivo removido a pedido do cliente")}
              </p>
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {d.feitaPor ?? "Pessoa sem nome no cadastro"}, {formatDateBR(d.feitaEm, fuso)} às{" "}
                {formatTimeBR(d.feitaEm, fuso)}
              </p>
              {d.desfeitaEm ? (
                <p className="text-xs [overflow-wrap:anywhere]">
                  Desfeita por {d.desfeitaPor ?? "pessoa sem nome no cadastro"},{" "}
                  {formatDateBR(d.desfeitaEm, fuso)} às {formatTimeBR(d.desfeitaEm, fuso)}
                </p>
              ) : podeDevolver && d.naoDesfaz ? (
                <p className="text-xs text-muted-foreground">
                  {TEXTOS_DA_DEVOLUCAO.naoDesfaz[d.naoDesfaz]}
                </p>
              ) : null}
            </div>
            <div className="shrink-0 text-right">
              <p className={d.desfeitaEm ? "line-through" : "font-medium"}>
                {formatCents(d.centavos)}
              </p>
              <p className="text-xs text-muted-foreground">{rotuloMetodoPagamento(d.forma)}</p>
              {podeDevolver && !d.desfeitaEm && !d.naoDesfaz ? (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Desfazer a devolução de ${formatCents(d.centavos)}`}
                  onClick={() => setDesfazendo(d)}
                >
                  Desfazer
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <ConfirmarAcao
        aberto={desfazendo !== null}
        onFechar={() => setDesfazendo(null)}
        titulo="Desfazer esta devolução?"
        descricao={
          desfazendo
            ? `${TEXTOS_DA_DEVOLUCAO.desfazer(desfazendo.centavos, desfazendo.forma)} ${avisoAoDesfazer}`.trim()
            : undefined
        }
        rotuloConfirmar="Desfazer devolução"
        rotuloCancelar="Voltar"
        onConfirmar={async () => {
          const r = await desfazerDevolucao(desfazendo!.id);
          aoDesfazer();
          if (!r.ok) throw new ErroComMensagemPronta(r.mensagem);
          toast.success("Devolução desfeita.");
        }}
      />
    </>
  );
}
