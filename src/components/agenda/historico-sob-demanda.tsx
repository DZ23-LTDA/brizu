import { useId, useState } from "react";

import { HistoricoDoAtendimento } from "@/components/agenda/historico-do-atendimento";

/**
 * O histórico do atendimento sob demanda, para as listas (Hoje e agenda do profissional): fechado por padrão, e
 * só ao abrir é que o histórico é lido (uma leitura por atendimento aberto, nunca uma por linha da lista). Quem
 * pode ver continua sendo decidido pelo banco (operador da loja, ou o profissional do próprio atendimento).
 */
export function HistoricoSobDemanda({
  appointmentId,
  descricao,
  fuso,
}: {
  appointmentId: string;
  /** "Ana às 10:00 (Corte)": para o nome acessível do botão */
  descricao: string;
  /** Fuso da loja (shops.timezone) para a hora de cada linha. */
  fuso?: string;
}) {
  const [aberto, setAberto] = useState(false);
  const idDoPainel = useId();

  return (
    <div className="w-full">
      <button
        type="button"
        aria-label={`${aberto ? "Ocultar histórico" : "Ver histórico"} de ${descricao}`}
        aria-expanded={aberto}
        aria-controls={idDoPainel}
        onClick={() => setAberto((v) => !v)}
        className="min-h-11 rounded-md px-1 text-sm font-medium text-gold-ink underline-offset-4 hover:underline"
      >
        {aberto ? "Ocultar histórico" : "Ver histórico"}
      </button>
      <div id={idDoPainel} hidden={!aberto}>
        {aberto ? <HistoricoDoAtendimento appointmentId={appointmentId} fuso={fuso} /> : null}
      </div>
    </div>
  );
}
