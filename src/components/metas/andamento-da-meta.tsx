import { useId, type ReactNode } from "react";
import { Progress } from "@/components/ui/progress";
import { formatCents } from "@/lib/comum/format";
import {
  andamentoDosAtendimentos,
  andamentoDoValor,
  diaEMes,
  textoDaMeta,
  type Andamento,
  type MetaDoMes,
  type Realizado,
} from "@/lib/financeiro/metas";

function Medida({
  rotulo,
  andamento,
  children,
}: {
  rotulo: string;
  andamento: Andamento;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <p id={id} className="text-sm text-muted-foreground">
        {rotulo}
      </p>
      <p className="tabular-nums">
        <span className="font-semibold">{andamento.feito}</span>{" "}
        <span className="text-sm text-muted-foreground">de {andamento.meta}</span>
      </p>
      <Progress value={andamento.percentual} aria-labelledby={id} />
      <p className="text-sm tabular-nums">
        {andamento.falta === null
          ? "Meta alcançada"
          : `${andamento.percentual}%, ${andamento.falta}`}
      </p>
      {children}
    </div>
  );
}

/** O andamento das metas definidas, igual para a dona e para o profissional. */
export function AndamentoDaMeta({ meta, realizado }: { meta: MetaDoMes; realizado: Realizado }) {
  const valor = andamentoDoValor(meta, realizado);
  const atendimentos = andamentoDosAtendimentos(meta, realizado);
  return (
    <div className="space-y-3">
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {valor && (
          <Medida rotulo="Valor atendido" andamento={valor}>
            <DeOndeVem realizado={realizado} />
          </Medida>
        )}
        {atendimentos && <Medida rotulo="Atendimentos concluídos" andamento={atendimentos} />}
      </div>
      {meta.alterada && (
        <p className="text-sm text-muted-foreground">
          Meta alterada em {diaEMes(meta.alterada.dia)}. Antes: {textoDaMeta(meta.alterada.antes)}.
        </p>
      )}
    </div>
  );
}

/** Só com sessão de pacote: a primeira linha é a que bate com Relatórios. */
export function DeOndeVem({ realizado }: { realizado: Realizado }) {
  if (realizado.sessoes_centavos === 0) return null;
  return (
    <dl className="grid max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-0.5 text-sm tabular-nums">
      <dt className="text-muted-foreground">Atendimentos</dt>
      <dd className="text-right">{formatCents(realizado.atendimentos_centavos)}</dd>
      <dt className="text-muted-foreground">Sessões de pacote</dt>
      <dd className="text-right">{formatCents(realizado.sessoes_centavos)}</dd>
    </dl>
  );
}
