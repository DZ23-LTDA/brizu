import { StickyNote } from "lucide-react";
import { precoDoAtendimento } from "@/lib/agenda/valor-do-servico";

import { quemNoHorario } from "@/components/agenda/quem-no-horario";
import { ROTULO_SELO } from "@/components/agenda/selos-agendamento";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { vaosEntreAtendimentos } from "@/lib/agenda/vaos-do-dia";
import { getStatusDef, toUiStatus } from "@/lib/appointment-status";
import { formatTimeBR } from "@/lib/comum/format";
import { cn } from "@/lib/utils";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** O que a lista precisa de cada atendimento (a linha da Agenda tem mais campos). */
export type AtendimentoDaLista = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  price: number;
  preco_a_confirmar?: boolean;
  checked_in_at?: string | null;
  professional_id: string | null;
  professional?: { name: string } | null;
  service?: { name: string } | null;
  client?: { name: string; phone?: string | null; observacao?: { texto: string } | null } | null;
  /** R61: quem é atendido, quando não é o dono da ficha */
  atendido_nome?: string | null;
};

/**
 * Um atendimento como cartão de toque (no celular, no lugar da grade): horário, cliente,
 * serviço, situação em texto e valor. O cartão inteiro é o botão que abre o detalhe, com
 * pelo menos 44 px. `mostrarProfissional` acrescenta quem atende (visão de todos).
 */
export function CartaoDeAtendimento({
  a,
  mostrarProfissional,
  destacado = false,
  fuso,
  onAbrir,
}: {
  a: AtendimentoDaLista;
  /** aberto por um link: ganha um contorno */
  destacado?: boolean;
  mostrarProfissional: boolean;
  /** o fuso da loja (shops.timezone): o horário escrito no cartão */
  fuso: string;
  onAbrir: (id: string) => void;
}) {
  const doRamo = useTextoDoRamo();
  const situacao = getStatusDef(toUiStatus(a.status, a.checked_in_at));
  const quem = quemNoHorario(a, doRamo("Cliente"));
  const encerrado = situacao.status === "canceled" || situacao.status === "no_show";
  return (
    <button
      type="button"
      onClick={() => onAbrir(a.id)}
      data-atendimento={a.id}
      data-testid="agenda-lista-appt"
      data-status={situacao.status}
      // sem aria-label: o nome acessível é o texto do próprio cartão (hora, cliente, serviço,
      // situação e valor), o que o axe pede (label-content-name-mismatch)
      className={cn(
        "flex min-h-14 w-full items-start justify-between gap-3 rounded-lg border bg-card p-3 text-left",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        situacao.borderClass,
        encerrado && "opacity-80",
        destacado && "outline outline-2 outline-primary",
      )}
      data-destacado={destacado || undefined}
    >
      <span className="min-w-0">
        <span className="block text-sm font-semibold tabular-nums">
          {formatTimeBR(a.starts_at, fuso)} às {formatTimeBR(a.ends_at, fuso)}
        </span>
        <span className={cn("block truncate font-medium", encerrado && "line-through")}>
          {quem.principal}
        </span>
        {quem.por && (
          <span className="block truncate text-xs text-muted-foreground">por {quem.por}</span>
        )}
        <span className="block truncate text-sm text-muted-foreground">
          {a.service?.name ?? "Serviço"}
          {mostrarProfissional && a.professional?.name ? ` · ${a.professional.name}` : ""}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1.5">
        <Badge variant="outline" className={cn(situacao.bgClass, situacao.textClass)}>
          {situacao.label}
        </Badge>
        <span className="text-sm tabular-nums">{precoDoAtendimento(a)}</span>
        {a.client?.observacao && (
          <span title={ROTULO_SELO.observacao} data-selo="observacao">
            <StickyNote className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">{ROTULO_SELO.observacao}</span>
          </span>
        )}
      </span>
    </button>
  );
}

/**
 * A Lista do dia (celular): os atendimentos do dia carregado, por horário, num cartão
 * cada, com o filtro de profissional (`profissionalId`; `null` = todos). Dia sem
 * atendimento diz isso; o botão de novo agendamento fica no topo da Agenda. Com um
 * profissional só na lista, cada vão entre dois atendimentos dele ganha o "Encaixar"
 * (horário cheio não ganha: o banco não aceita dois na mesma hora).
 */
export function ListaDoDia({
  atendimentos,
  profissionalId,
  destacadoId = null,
  fuso,
  onAbrir,
  onEncaixar,
}: {
  atendimentos: AtendimentoDaLista[];
  destacadoId?: string | null;
  profissionalId: string | null;
  /** o fuso da loja (shops.timezone) */
  fuso: string;
  onAbrir: (id: string) => void;
  /** a hora no relógio da loja (HH:MM) em que o vão começa */
  onEncaixar: (profissionalId: string, hora: string) => void;
}) {
  const doDia = atendimentos
    .filter((a) => !profissionalId || a.professional_id === profissionalId)
    .sort((x, y) => x.starts_at.localeCompare(y.starts_at));
  if (doDia.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        Nenhum atendimento neste dia{profissionalId ? " para este profissional" : ""}.
      </p>
    );
  }
  const quem = profissionalId ?? doDia[0]!.professional_id;
  const vaos =
    quem && doDia.every((a) => a.professional_id === quem)
      ? vaosEntreAtendimentos(doDia, new Date())
      : null;
  return (
    <ul className="space-y-2" aria-label="Atendimentos do dia">
      {doDia.map((a) => (
        <li key={a.id}>
          <CartaoDeAtendimento
            a={a}
            mostrarProfissional={!profissionalId}
            destacado={a.id === destacadoId}
            fuso={fuso}
            onAbrir={onAbrir}
          />
          {vaos?.has(a.id) && (
            <Button
              variant="outline"
              className="mt-2 min-h-11 w-full border-dashed"
              onClick={() => onEncaixar(quem!, formatTimeBR(vaos.get(a.id)!, fuso))}
            >
              Encaixar às {formatTimeBR(vaos.get(a.id)!, fuso)}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
