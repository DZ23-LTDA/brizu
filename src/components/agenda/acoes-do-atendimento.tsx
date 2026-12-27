import type { ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatTimeBR } from "@/lib/comum/format";
import { acoesDaSituacao, type AcaoDoAtendimento } from "@/lib/agenda/acoes-da-situacao";
import { cn } from "@/lib/utils";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * As ações de um atendimento, desenhadas a partir da tabela única (src/lib/agenda/acoes-da-situacao.ts):
 * UMA ação principal em destaque, as secundárias ao lado (desenhadas pela tela: Remarcar, QR, Desfazer)
 * e o resto atrás do "⋯". O mesmo desenho no detalhe, no Quadro e no Hoje.
 */

const ROTULO: Partial<Record<AcaoDoAtendimento, string>> = {
  confirmar: "Confirmar",
  chegou: "Chegou",
  concluir: "Concluir",
  faltou: "Marcar falta",
  cancelar: "Cancelar",
};

type AtendimentoParaAcoes = {
  status: string;
  checked_in_at?: string | null;
  starts_at: string;
  clientName?: string | null;
};

export function AcoesDoAtendimento({
  atendimento,
  fuso,
  onAcao,
  secundaria,
  semMenu = false,
  permitidas,
  className,
}: {
  atendimento: AtendimentoParaAcoes;
  /** Fuso da loja (shops.timezone) para a hora no nome acessível dos botões. */
  fuso: string;
  /** confirmar, chegou, concluir, faltou e cancelar; a tela decide o que gravar */
  onAcao: (acao: AcaoDoAtendimento) => void;
  /** desenha uma ação secundária (Remarcar, QR, Desfazer...); `null` a oculta */
  secundaria?: (acao: AcaoDoAtendimento) => ReactNode;
  /** só a ação principal (o Quadro): o resto está no detalhe */
  semMenu?: boolean;
  /** só estas ações aparecem (o profissional não cancela nem remarca); sem a lista, todas da tabela */
  permitidas?: readonly AcaoDoAtendimento[];
  className?: string;
}) {
  const doRamo = useTextoDoRamo();
  const todas = acoesDaSituacao(atendimento);
  const vale = (acao: AcaoDoAtendimento) => !permitidas || permitidas.includes(acao);
  const acoes = {
    ...todas,
    principal: todas.principal && vale(todas.principal) ? todas.principal : null,
    secundarias: todas.secundarias.filter(vale),
    menu: todas.menu.filter(vale),
  };
  const cliente = atendimento.clientName ?? doRamo("Cliente");
  const hora = formatTimeBR(atendimento.starts_at, fuso);
  // o nome acessível começa pelo texto visível (WCAG 2.5.3) e diz de quem é o atendimento
  const nome = (acao: AcaoDoAtendimento): string | undefined => {
    switch (acao) {
      case "confirmar":
        return `Confirmar agendamento de ${cliente} às ${hora}`;
      case "faltou":
        return `Marcar falta de ${cliente} às ${hora}`;
      case "cancelar":
        return `Cancelar o atendimento de ${cliente} às ${hora}`;
      default:
        return undefined;
    }
  };
  const secundarias = acoes.secundarias
    .map((acao) => ({ acao, no: secundaria?.(acao) ?? null }))
    .filter((s) => s.no !== null);
  const menu = semMenu ? [] : acoes.menu.filter((acao) => ROTULO[acao]);

  if (!acoes.principal && secundarias.length === 0 && menu.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {acoes.principal && ROTULO[acoes.principal] ? (
        <Button
          data-acao-principal={acoes.principal}
          aria-label={nome(acoes.principal)}
          onClick={() => onAcao(acoes.principal!)}
        >
          {ROTULO[acoes.principal]}
        </Button>
      ) : null}
      {secundarias.map((s) => (
        <span key={s.acao} className="contents">
          {s.no}
        </span>
      ))}
      {menu.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              aria-label={`Mais ações de ${cliente} às ${hora}`}
              data-acoes-menu
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {menu.map((acao) => (
              <DropdownMenuItem
                key={acao}
                className={cn(
                  "min-h-11",
                  acao === "faltou" || acao === "cancelar" ? "text-destructive" : undefined,
                )}
                aria-label={nome(acao)}
                onSelect={() => onAcao(acao)}
              >
                {ROTULO[acao]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
