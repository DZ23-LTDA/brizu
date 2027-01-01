/**
 * "Como chegar" e "Salvar no calendário" do horário marcado. Um só bloco para as
 * três telas em que o cliente revê o horário (link do horário, Meus agendamentos
 * e o pagamento confirmado), para ninguém ter de procurar o mapa ou o calendário
 * em outro lugar. Cada botão só existe quando há o que levar: sem endereço não há
 * rota, e horário que ainda depende de pagamento não vai para o calendário.
 */
import { CalendarPlus, Navigation } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  enderecoDoIcs,
  linkDoGoogleAgenda,
  type Compromisso,
} from "@/lib/agenda/expediente/calendario";

export function ComoChegarECalendario({
  compromisso,
  rota,
  className,
}: {
  compromisso: Compromisso | null;
  /** link de rota do mapa (contatosDaLoja); null sem endereço */
  rota: string | null;
  className?: string;
}) {
  if (!compromisso && !rota) return null;
  return (
    <div
      role="group"
      aria-label="Chegar ao horário e salvar no calendário"
      className={className ?? "grid grid-cols-1 gap-2 sm:grid-cols-2"}
    >
      {rota ? (
        <Button asChild variant="outline" className="sm:col-span-2">
          <a href={rota} target="_blank" rel="noopener noreferrer">
            <Navigation className="mr-1 h-4 w-4" aria-hidden="true" />
            Como chegar
            <span className="sr-only"> (abre em nova aba)</span>
          </a>
        </Button>
      ) : null}
      {compromisso ? (
        <>
          <Button asChild variant="outline">
            <a href={enderecoDoIcs(compromisso, new Date())} download="agendamento.ics">
              <CalendarPlus className="mr-1 h-4 w-4" aria-hidden="true" />
              Salvar no calendário
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href={linkDoGoogleAgenda(compromisso)} target="_blank" rel="noopener noreferrer">
              <CalendarPlus className="mr-1 h-4 w-4" aria-hidden="true" />
              Google Agenda
              <span className="sr-only"> (abre em nova aba)</span>
            </a>
          </Button>
        </>
      ) : null}
    </div>
  );
}
