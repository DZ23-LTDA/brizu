import { dataValida, instanteNaLoja } from "@/lib/shop-clock";
import { useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { UiAppointmentStatus } from "@/lib/appointment-status";
import type { AppointmentStatus } from "@/integrations/supabase/types-helpers";

export type TimelineAppt = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: AppointmentStatus;
  price: number;
  professional_id: string | null;
  professional: { name: string } | null;
  service: { name: string } | null;
  client: { name: string; phone: string } | null;
};

export type TimelineBlock = {
  id: string;
  professional_id: string | null;
  starts_at: string;
  ends_at: string;
  title: string;
};

type Professional = { id: string; name: string };

const SLOT_MIN = 15;
const PX_PER_SLOT = 24; // 1.5 rem ~ 24px → 96px/hour
// Defaults are SAFETY fallbacks usados apenas se o consumidor não passar startHour/endHour
// (ex.: chamadas legadas). A grade real vem de business_hours, propagada pela página da Agenda.
const DEFAULT_START_HOUR = 7;
const DEFAULT_END_HOUR = 22;

// Shell = background + border only. Text colors are applied explicitly
// (#111827 / #374151) so contrast stays WCAG AA in light mode regardless
// of the status color. Dark-mode shells keep their own lighter text tokens.
const STATUS_SHELL: Record<UiAppointmentStatus, string> = {
  pending: "bg-status-aviso-bg border-status-aviso",
  confirmed: "bg-status-info-bg border-status-info",
  arrived: "bg-status-chegou-bg border-status-chegou",
  completed: "bg-status-sucesso-bg border-status-sucesso",
  canceled: "bg-status-neutro-bg border-status-neutro",
  no_show: "bg-status-faltou-bg border-status-faltou",
};

const STATUS_TEXT: Record<UiAppointmentStatus, string> = {
  pending: "text-status-aviso-fg",
  confirmed: "text-status-info-fg",
  arrived: "text-status-chegou-fg",
  completed: "text-status-sucesso-fg",
  canceled: "text-status-neutro-fg",
  no_show: "text-status-faltou-fg",
};

function minutesFromStart(iso: string, dateStr: string, startHour: number): number {
  const d = new Date(iso);
  // data inválida não derruba a grade (posição 0)
  if (!dataValida(dateStr)) return 0;
  // meia-noite do dia no relógio da loja (o navegador pode estar em outro fuso)
  const ref = instanteNaLoja(dateStr, "00:00");
  const diff = (d.getTime() - ref.getTime()) / 60000;
  return diff - startHour * 60;
}

function slotPosition(iso: string, dateStr: string, startHour: number) {
  const m = minutesFromStart(iso, dateStr, startHour);
  return (m / SLOT_MIN) * PX_PER_SLOT;
}

export function TimelineDay({
  date,
  professionals,
  appointments,
  blocks,
  startHour = DEFAULT_START_HOUR,
  endHour = DEFAULT_END_HOUR,
  onSlotClick,
  onApptClick,
  onApptMove,
}: {
  date: string;
  professionals: Professional[];
  appointments: TimelineAppt[];
  blocks: TimelineBlock[];
  /** Hora de abertura (0–24). Vem de business_hours da loja para o weekday exibido. */
  startHour?: number;
  /** Hora de fechamento (0–24, com 24 = meia-noite do dia seguinte). */
  endHour?: number;
  onSlotClick?: (professionalId: string, time: string) => void;
  onApptClick?: (id: string) => void;
  onApptMove?: (id: string, professionalId: string, time: string) => void;
}) {
  const cols = useMemo<Professional[]>(
    () => (professionals.length > 0 ? professionals : [{ id: "none", name: "Sem profissional" }]),
    [professionals],
  );

  const totalSlots = Math.max(1, ((endHour - startHour) * 60) / SLOT_MIN);
  const colHeight = totalSlots * PX_PER_SLOT;

  const labels = useMemo(() => {
    const arr: string[] = [];
    const startMin = startHour * 60;
    const endMin = endHour * 60;
    for (let total = startMin; total < endMin; total += SLOT_MIN) {
      const h = Math.floor(total / 60) % 24;
      const m = total % 60;
      arr.push(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
    }
    return arr;
  }, [startHour, endHour]);

  return (
    <Card className="overflow-x-auto p-0">
      <div className="flex min-w-fit">
        {/* Time gutter */}
        <div className="sticky left-0 bg-card z-20 border-r border-border">
          <div className="h-10 border-b border-border" />
          {labels.map((t) => (
            <div
              key={t}
              className="text-xs text-muted-foreground text-right pr-2 border-b border-border/40"
              style={{ height: PX_PER_SLOT }}
            >
              {t.endsWith(":00") ? t : ""}
            </div>
          ))}
        </div>

        {/* Professional columns */}
        {cols.map((prof) => {
          const profAppts = appointments.filter((a) => (a.professional_id ?? "none") === prof.id);
          const profBlocks = blocks.filter(
            (b) => b.professional_id === null || b.professional_id === prof.id,
          );
          return (
            <div key={prof.id} className="flex-1 min-w-[180px] relative border-r border-border">
              <div className="h-10 border-b border-border px-3 flex items-center font-medium text-sm sticky top-0 bg-card z-10">
                {prof.name}
              </div>
              <div className="relative" style={{ height: colHeight }}>
                {/* Click grid */}
                {labels.map((t, i) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => onSlotClick?.(prof.id, t)}
                    onDragOver={(e) => {
                      if (onApptMove) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      const id = e.dataTransfer.getData("text/appt");
                      if (id && onApptMove) onApptMove(id, prof.id, t);
                    }}
                    className={cn(
                      "absolute left-0 right-0 hover:bg-primary/5 transition",
                      i % 4 === 0 ? "border-t border-border" : "border-t border-border/30",
                    )}
                    style={{ top: i * PX_PER_SLOT, height: PX_PER_SLOT }}
                  />
                ))}

                {/* Blocks */}
                {profBlocks.map((b) => {
                  const top = slotPosition(b.starts_at, date, startHour);
                  const height = Math.max(
                    PX_PER_SLOT,
                    slotPosition(b.ends_at, date, startHour) - top,
                  );
                  if (top + height < 0 || top > colHeight) return null;
                  return (
                    <div
                      key={b.id}
                      className="faixa-bloqueio absolute left-1 right-1 overflow-hidden rounded border border-status-neutro/40 px-1.5 py-0.5 text-xs leading-tight pointer-events-none"
                      style={{ top: Math.max(0, top), height }}
                    >
                      {/* listrado = bloqueio (v1 1.1); o texto fica num fundo liso para não perder contraste */}
                      <span className="block truncate rounded bg-status-neutro-bg px-1 font-medium text-status-neutro-fg">
                        Bloqueado: {b.title}
                      </span>
                    </div>
                  );
                })}

                {/* Appointments */}
                {profAppts.map((a) => {
                  const top = slotPosition(a.starts_at, date, startHour);
                  const height = Math.max(
                    PX_PER_SLOT,
                    slotPosition(a.ends_at, date, startHour) - top,
                  );
                  if (top + height < 0 || top > colHeight) return null;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      draggable={Boolean(onApptMove)}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/appt", a.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onClick={() => onApptClick?.(a.id)}
                      // O status vai no DOM porque a cor é a única diferença
                      // entre "confirmado" e "cancelado" nesta timeline, e cor
                      // não é asserção: um teste de tempo real que procurasse o
                      // texto "Cancelado" acertaria a LEGENDA e passaria com a
                      // agenda parada.
                      data-testid="agenda-appt"
                      data-status={a.status}
                      className={cn(
                        "absolute left-1 right-1 rounded border text-left px-2 py-1 text-xs hover:shadow-md transition cursor-grab active:cursor-grabbing",
                        STATUS_SHELL[a.status],
                        a.status === "canceled" && "line-through",
                      )}
                      style={{ top: Math.max(0, top), height, zIndex: 5 }}
                    >
                      <div className={cn("truncate font-semibold", STATUS_TEXT[a.status])}>
                        {a.client?.name ?? "Cliente"}
                      </div>
                      <div className={cn("truncate font-medium opacity-80", STATUS_TEXT[a.status])}>
                        {a.service?.name ?? "Serviço"}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export function TimelineLegend() {
  // A legenda lista exatamente os estados que esta timeline consegue renderizar.
  // "Em curso" saiu: não existe no enum `appointment_status` nem em coluna alguma,
  // então nenhum agendamento jamais apareceria com essa cor.
  const items: { label: string; status: UiAppointmentStatus }[] = [
    { label: "Aguardando", status: "pending" },
    { label: "Confirmado", status: "confirmed" },
    { label: "Chegou", status: "arrived" },
    { label: "Finalizado", status: "completed" },
    { label: "Cancelado", status: "canceled" },
    { label: "No-show", status: "no_show" },
  ];
  return (
    <div className="flex flex-wrap gap-2">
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
