import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CancelarAdiantamento } from "@/components/adiantamentos/cancelar-adiantamento";
import { DarAdiantamento } from "@/components/adiantamentos/dar-adiantamento";
import { EncerrarAdiantamento } from "@/components/adiantamentos/encerrar-adiantamento";
import { ListaDeAdiantamentos } from "@/components/adiantamentos/lista-de-adiantamentos";
import { formatCents } from "@/lib/comum/format";
import type { Adiantamento, AdiantamentosDoProfissional } from "@/lib/financeiro/adiantamentos";

/** Os adiantamentos de cada profissional, dar, cancelar e encerrar. Só a dona e a sócia: o banco decide. */
export function AdiantamentosDaEquipe({
  loja,
  fuso,
  equipe,
  onMudou,
}: {
  loja: string;
  fuso: string;
  equipe: AdiantamentosDoProfissional[];
  onMudou: () => void;
}) {
  const [dando, setDando] = useState(false);
  const [cancelando, setCancelando] = useState<{ nome: string; adiantamento: Adiantamento } | null>(
    null,
  );
  const [encerrando, setEncerrando] = useState<AdiantamentosDoProfissional | null>(null);
  const comAdiantamento = equipe.filter((p) => p.adiantamentos.length > 0);
  const naoCobrado = equipe.reduce((t, p) => t + p.nao_cobrado_cents, 0);
  const temEquipe = equipe.some((p) => p.na_equipe);

  return (
    <section aria-label="Adiantamentos da equipe" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Adiantamentos da equipe</h2>
          <p className="text-sm text-muted-foreground">
            Comissão paga antes. Não conta como despesa. O profissional vê os próprios
            adiantamentos.
          </p>
          {naoCobrado > 0 ? (
            <p className="mt-1 text-sm">
              Adiantamentos não cobrados:{" "}
              <span className="font-semibold tabular-nums">{formatCents(naoCobrado)}</span>. Não
              estão nas despesas.
            </p>
          ) : null}
        </div>
        <Button variant="outline" disabled={!temEquipe} onClick={() => setDando(true)}>
          Dar adiantamento
        </Button>
      </div>
      {comAdiantamento.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {temEquipe
            ? "Nenhum adiantamento registrado."
            : "Cadastre um profissional para dar um adiantamento."}
        </p>
      ) : (
        <Card className="divide-y">
          {comAdiantamento.map((p) => (
            <details key={p.profissional_id} className="p-4">
              <summary className="min-h-11 cursor-pointer">
                <span className="font-semibold [overflow-wrap:anywhere]">{p.nome}</span>{" "}
                {p.na_equipe ? null : <Badge variant="secondary">Fora da equipe</Badge>}
                <span className="block text-sm text-muted-foreground">
                  {p.saldo_cents > 0
                    ? `${p.na_equipe ? "Falta descontar" : "Falta acertar"} ${formatCents(p.saldo_cents)}`
                    : "Nada em aberto"}
                </span>
              </summary>
              <ListaDeAdiantamentos
                adiantamentos={p.adiantamentos}
                baixas={p.baixas}
                fuso={fuso}
                acao={(v) =>
                  v.cancelado_em || v.baixado_cents > 0 ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Cancelar o adiantamento de ${formatCents(v.valor_cents)} de ${p.nome}`}
                      onClick={() => setCancelando({ nome: p.nome, adiantamento: v })}
                    >
                      Cancelar
                    </Button>
                  )
                }
              />
              {p.saldo_cents > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Encerrar o que falta do adiantamento de ${p.nome}`}
                  onClick={() => setEncerrando(p)}
                >
                  Encerrar o que falta
                </Button>
              ) : null}
            </details>
          ))}
        </Card>
      )}
      {dando ? (
        <DarAdiantamento
          loja={loja}
          equipe={equipe}
          onFechar={() => setDando(false)}
          onMudou={onMudou}
        />
      ) : null}
      {encerrando ? (
        <EncerrarAdiantamento
          loja={loja}
          pessoa={encerrando}
          onFechar={() => setEncerrando(null)}
          onMudou={onMudou}
        />
      ) : null}
      {cancelando ? (
        <CancelarAdiantamento
          nome={cancelando.nome}
          adiantamento={cancelando.adiantamento}
          onFechar={() => setCancelando(null)}
          onMudou={onMudou}
        />
      ) : null}
    </section>
  );
}
