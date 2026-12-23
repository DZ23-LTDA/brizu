import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { UiAppointmentStatus } from "@/lib/appointment-status";
import { STATUS_SHELL, STATUS_TEXT } from "@/components/agenda/estilo-do-status";

/**
 * Legenda da Agenda: a chave de leitura da grade do dia, logo abaixo dela (era o último cartão do painel
 * lateral, a ~1000 px da grade que explica). Módulo próprio, fora da linha do tempo.
 */
export function LegendaDaAgenda() {
  // A legenda lista exatamente os estados que a timeline consegue renderizar.
  // "Em curso" saiu: não existe no enum `appointment_status` nem em coluna alguma,
  // então nenhum agendamento jamais apareceria com essa cor.
  const items: { label: string; status: UiAppointmentStatus }[] = [
    { label: "Aguardando", status: "pending" },
    { label: "Confirmado", status: "confirmed" },
    { label: "Chegou", status: "arrived" },
    { label: "Finalizado", status: "completed" },
    { label: "Cancelado", status: "canceled" },
    { label: "Faltou", status: "no_show" },
  ];
  // Chave de leitura da grade, não uma seção: um rótulo discreto (apoio, no corpo normal e na cor de apoio) e os
  // selos na mesma linha. Sem título em negrito e sem cartão, para não competir com "Horários disponíveis".
  return (
    <div
      role="group"
      aria-label="Legenda"
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5"
    >
      <span aria-hidden="true" className="text-xs text-muted-foreground">
        Legenda
      </span>
      {items.map((i) => (
        <Badge
          key={i.status}
          variant="outline"
          className={cn("border font-medium", STATUS_SHELL[i.status], STATUS_TEXT[i.status])}
        >
          {i.label}
        </Badge>
      ))}
    </div>
  );
}
