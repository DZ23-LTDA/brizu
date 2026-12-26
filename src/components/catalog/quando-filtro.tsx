/**
 * "Quando": filtro por dia da busca (R57 F3). Só faz sentido com um serviço aplicado (a
 * consulta de "tem horário" precisa dele); sem serviço, a linha diz o que fazer em vez de
 * sumir. Um grupo com nome, alvos de 44 px; a 390 px os botões rolam na horizontal.
 */
import { useId } from "react";
import {
  amanhaDaPlataforma,
  hojeDaPlataforma,
  ultimoDiaDaBusca,
} from "@/lib/loja/tem-horario-pagina";

const OPCAO =
  "inline-flex h-11 shrink-0 snap-start items-center rounded-md border px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function QuandoFiltro({
  dia,
  temServico,
  onEscolher,
}: {
  /** dia aplicado (AAAA-MM-DD) ou "" */
  dia: string;
  /** há um serviço aplicado na busca */
  temServico: boolean;
  onEscolher: (dia: string) => void;
}) {
  const idAjuda = useId();
  const idData = useId();
  const hoje = hojeDaPlataforma();
  const amanha = amanhaDaPlataforma();
  const outroDia = dia !== "" && dia !== hoje && dia !== amanha;

  if (!temServico && !dia) {
    return (
      <p className="border-b border-border py-4 text-sm text-muted-foreground">
        Escolha um serviço para ver quem tem horário.
      </p>
    );
  }

  const classe = (ativo: boolean) =>
    `${OPCAO} ${
      ativo
        ? "border-foreground bg-foreground text-background"
        : "border-input bg-background text-foreground hover:border-foreground"
    }`;

  return (
    <div
      role="group"
      aria-label="Quando"
      aria-describedby={idAjuda}
      className="border-b border-border py-4"
    >
      <div className="flex snap-x gap-2 overflow-x-auto pb-1">
        <button
          type="button"
          aria-pressed={dia === ""}
          className={classe(dia === "")}
          onClick={() => onEscolher("")}
        >
          Qualquer dia
        </button>
        <button
          type="button"
          aria-pressed={dia === hoje}
          className={classe(dia === hoje)}
          onClick={() => onEscolher(hoje)}
        >
          Hoje
        </button>
        <button
          type="button"
          aria-pressed={dia === amanha}
          className={classe(dia === amanha)}
          onClick={() => onEscolher(amanha)}
        >
          Amanhã
        </button>
        <label
          htmlFor={idData}
          className={`${classe(outroDia)} cursor-pointer gap-2 font-semibold`}
        >
          Escolher dia
          <input
            id={idData}
            type="date"
            min={hoje}
            max={ultimoDiaDaBusca(hoje)}
            value={outroDia ? dia : ""}
            onChange={(event) => event.target.value && onEscolher(event.target.value)}
            className="h-8 rounded border border-input bg-background px-1 text-sm font-normal text-foreground"
          />
        </label>
      </div>
      <p id={idAjuda} className="mt-2 text-xs text-muted-foreground">
        {temServico
          ? "O primeiro horário livre aparece no momento da consulta e pode ser tomado até você abrir o agendamento."
          : "Escolha um serviço para ver quem tem horário."}
      </p>
    </div>
  );
}
