import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { DialogoDaForma } from "@/components/gorjetas/dialogo-da-forma";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { formatCents, formatDateBR } from "@/lib/comum/format";
import {
  desfazerEntrega,
  entregarGorjetas,
  lerGorjetasDaLoja,
  MAXIMO_POR_ENTREGA,
  TEXTOS_DA_GORJETA,
  type GorjetasDaLoja,
} from "@/lib/financeiro/gorjetas";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

/** Quanto o estabelecimento deve de gorjeta a cada pessoa, e marcar entregue. Só a dona e a sócia: o banco decide. */
export function GorjetasAEntregar({ loja, fuso }: { loja: string; fuso: string }) {
  const leitura = useQuery({
    queryKey: ["gorjetas-da-loja", loja],
    queryFn: () => lerGorjetasDaLoja(loja),
    // dinheiro e papel de quem lê mudam: nada fica guardado para a próxima pessoa ou visita
    gcTime: 0,
  });
  // os ids ficam presos ao que a janela mostrou
  const [entregando, setEntregando] = useState<{
    nome: string;
    ids: string[];
    total: number;
  } | null>(null);
  const [desfazendo, setDesfazendo] = useState<GorjetasDaLoja["entregues"][number] | null>(null);

  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar as gorjetas."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  }
  if (!leitura.data) return null;
  const { a_entregar, entregues } = leitura.data;

  return (
    <section aria-label="Gorjetas" className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold">Gorjetas</h2>
        <p className="text-sm text-muted-foreground">
          Entraram pelo caixa e são do profissional. Não contam como receita.
        </p>
      </div>
      {a_entregar.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma gorjeta a entregar.</p>
      ) : (
        <Card className="divide-y">
          {a_entregar.map((p) => (
            <div
              key={p.profissional_id}
              className="flex flex-wrap items-center justify-between gap-3 p-4"
            >
              <div className="min-w-0">
                <p className="font-semibold [overflow-wrap:anywhere]">{p.nome}</p>
                <p className="text-xs text-muted-foreground">
                  {p.gorjetas.length === 1 ? "1 gorjeta" : `${p.gorjetas.length} gorjetas`}, desde{" "}
                  {formatDateBR(p.gorjetas[0].registrada_em, fuso)}
                </p>
                {p.na_equipe ? null : <Badge variant="secondary">Fora da equipe</Badge>}
              </div>
              <div className="flex items-center gap-3">
                <span className="font-semibold tabular-nums">{formatCents(p.total_cents)}</span>
                <Button
                  size="sm"
                  aria-label={`Entregar gorjetas de ${p.nome}`}
                  onClick={() => {
                    const lote = p.gorjetas.slice(0, MAXIMO_POR_ENTREGA);
                    setEntregando({
                      nome: p.nome,
                      ids: lote.map((g) => g.id),
                      total: lote.reduce((soma, g) => soma + g.valor_cents, 0),
                    });
                  }}
                >
                  Entregar
                </Button>
              </div>
            </div>
          ))}
        </Card>
      )}
      {entregues.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Últimas entregues</h3>
          <ul className="divide-y">
            {entregues.map((g) => (
              <li key={g.id} className="flex items-start justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <p className="[overflow-wrap:anywhere]">{g.nome}</p>
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {formatDateBR(g.entregue_em, fuso)}, por{" "}
                    {g.entregue_por ?? "pessoa sem nome no cadastro"}
                  </p>
                  {g.nao_desfaz ? (
                    <p className="text-xs text-muted-foreground">
                      {TEXTOS_DA_GORJETA.naoDesfaz[g.nao_desfaz]}
                    </p>
                  ) : null}
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-medium tabular-nums">{formatCents(g.valor_cents)}</p>
                  <p className="text-xs text-muted-foreground">{rotuloMetodoPagamento(g.forma)}</p>
                  {g.nao_desfaz ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Desfazer a entrega de ${formatCents(g.valor_cents)} a ${g.nome}`}
                      onClick={() => setDesfazendo(g)}
                    >
                      Desfazer
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {entregando ? (
        <DialogoDaForma
          titulo="Entregar a gorjeta?"
          descricao={`${formatCents(entregando.total)} para ${entregando.nome}. Registre só depois de pagar.`}
          rotuloConfirmar="Registrar entrega"
          onFechar={() => setEntregando(null)}
          onConfirmar={async (forma) => {
            const r = await entregarGorjetas(loja, entregando.ids, forma);
            void leitura.refetch();
            if (!r.ok) return r.mensagem;
            toast.success("Entrega registrada.");
            return null;
          }}
        />
      ) : null}
      <ConfirmarAcao
        aberto={desfazendo !== null}
        onFechar={() => setDesfazendo(null)}
        titulo="Desfazer esta entrega?"
        descricao={
          desfazendo
            ? `Os ${formatCents(desfazendo.valor_cents)} voltam a constar como devidos a ${desfazendo.nome}.`
            : ""
        }
        rotuloConfirmar="Desfazer entrega"
        rotuloCancelar="Voltar"
        onConfirmar={async () => {
          const r = await desfazerEntrega(desfazendo!.id);
          void leitura.refetch();
          if (!r.ok) throw new ErroComMensagemPronta(r.mensagem);
          toast.success("Entrega desfeita.");
        }}
      />
    </section>
  );
}
