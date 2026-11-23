// Sprint 3 — Week view with drag-and-drop reschedule (dnd-kit).
// Slot-based grid: 15-minute slots, 8h–22h, columns = days of the week.

import { useMemo, useState } from "react";
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatMoney } from "@/lib/format";

export type WeekAppt = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  price: number;
  professional_id: string | null;
  service: { name: string } | null;
  client: { name: string } | null;
};

const SLOT_MINUTES = 15;
// Defaults SÃO SÓ fallback de segurança — a Agenda passa startHour/endHour reais
// derivados de business_hours via computeWeekHours().
const DEFAULT_DAY_START_HOUR = 8;
const DEFAULT_DAY_END_HOUR = 22;
const SLOT_PX = 14;

function startOfWeek(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const dow = d.getDay(); // 0=Sun
  d.setDate(d.getDate() - dow);
  return d;
}

function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

function fmtDay(d: Date): string {
  return d.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit" });
}

export function WeekView({
  appointments,
  weekStart,
  shopId,
  startHour = DEFAULT_DAY_START_HOUR,
  endHour = DEFAULT_DAY_END_HOUR,
  onReload,
}: {
  appointments: WeekAppt[];
  weekStart: Date;
  shopId: string;
  /** Hora de abertura da grade (0–24). Vem de business_hours, união da semana. */
  startHour?: number;
  /** Hora de fechamento (0–24, 24 = meia-noite do dia seguinte). */
  endHour?: number;
  onReload: () => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  const slotsPerDay = Math.max(1, ((endHour - startHour) * 60) / SLOT_MINUTES);

  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart],
  );

  async function handleDragEnd(e: DragEndEvent) {
    if (!e.over) return;
    const aptId = String(e.active.id);
    const [dayIdx, slotIdx] = String(e.over.id).split(":").map(Number);
    const apt = appointments.find((a) => a.id === aptId);
    if (!apt || !apt.professional_id) return;

    const newStart = new Date(days[dayIdx]);
    newStart.setHours(startHour, 0, 0, 0);
    newStart.setMinutes(newStart.getMinutes() + slotIdx * SLOT_MINUTES);

    const durationMs = new Date(apt.ends_at).getTime() - new Date(apt.starts_at).getTime();
    const newEnd = new Date(newStart.getTime() + durationMs);

    // Atomic move via reschedule_appointment_safe (validates auth, conflicts, blocks).
    const { data: rpcData, error } = await supabase.rpc("reschedule_appointment_safe", {
      _appointment_id: aptId,
      _professional_id: apt.professional_id,
      _starts_at: newStart.toISOString(),
      _ends_at: newEnd.toISOString(),
    });
    const row = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | { ok: boolean; error: string | null }
      | null
      | undefined;
    if (error || !row || row.ok !== true) {
      const code = row?.error ?? error?.message ?? "internal_error";
      const friendly =
        code === "slot_taken"
          ? "Horário em conflito com outro agendamento."
          : code === "blocked"
            ? "Esse horário está bloqueado na agenda."
            : code === "not_authorized"
              ? "Você não tem permissão para mover este agendamento."
              : code === "invalid_time" || code === "invalid_date"
                ? "Horário inválido."
                : code === "professional_invalid"
                  ? "Profissional inválido para esta loja."
                  : code;
      toast.error(friendly);
      return;
    }
    toast.success("Reagendado");
    // Best-effort Google Calendar sync.
    try {
      const { syncAppointmentToGoogle } = await import("@/lib/google-calendar.functions");
      void syncAppointmentToGoogle({ data: { appointmentId: aptId } }).catch(() => {});
    } catch {
      /* ignore */
    }
    onReload();
  }

  return (
    <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
      <div className="border border-border rounded-md overflow-auto">
        <div className="grid" style={{ gridTemplateColumns: `60px repeat(7, minmax(120px, 1fr))` }}>
          {/* Header */}
          <div className="sticky top-0 bg-card z-10 border-b border-border" />
          {days.map((d, i) => (
            <div
              key={i}
              className="sticky top-0 bg-card z-10 border-b border-l border-border px-2 py-2 text-xs font-medium text-center"
            >
              {fmtDay(d)}
            </div>
          ))}

          {/* Time column + slots */}
          <TimeColumn startHour={startHour} endHour={endHour} />
          {days.map((day, dayIdx) => (
            <DayColumn
              key={dayIdx}
              day={day}
              dayIdx={dayIdx}
              startHour={startHour}
              slotsPerDay={slotsPerDay}
              appointments={appointments.filter((a) => {
                const s = new Date(a.starts_at);
                return (
                  s.getFullYear() === day.getFullYear() &&
                  s.getMonth() === day.getMonth() &&
                  s.getDate() === day.getDate()
                );
              })}
            />
          ))}
        </div>
      </div>
    </DndContext>
  );
}

function TimeColumn({ startHour, endHour }: { startHour: number; endHour: number }) {
  return (
    <div className="border-r border-border">
      {Array.from({ length: endHour - startHour }, (_, h) => (
        <div
          key={h}
          className="text-[10px] text-muted-foreground px-1 text-right"
          style={{ height: SLOT_PX * 4 }}
        >
          {String((startHour + h) % 24).padStart(2, "0")}:00
        </div>
      ))}
    </div>
  );
}

function DayColumn({
  day,
  dayIdx,
  startHour,
  slotsPerDay,
  appointments,
}: {
  day: Date;
  dayIdx: number;
  startHour: number;
  slotsPerDay: number;
  appointments: WeekAppt[];
}) {
  return (
    <div className="relative border-l border-border">
      {Array.from({ length: slotsPerDay }, (_, slotIdx) => (
        <SlotCell key={slotIdx} dayIdx={dayIdx} slotIdx={slotIdx} />
      ))}
      {appointments.map((a) => (
        <ApptBlock key={a.id} appt={a} dayStart={day} startHour={startHour} />
      ))}
    </div>
  );
}

function SlotCell({ dayIdx, slotIdx }: { dayIdx: number; slotIdx: number }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${dayIdx}:${slotIdx}` });
  return (
    <div
      ref={setNodeRef}
      className={[
        "border-b border-border/40",
        slotIdx % 4 === 3 ? "border-b-border" : "",
        isOver ? "bg-primary/10" : "",
      ].join(" ")}
      style={{ height: SLOT_PX }}
    />
  );
}

function ApptBlock({
  appt,
  dayStart,
  startHour,
}: {
  appt: WeekAppt;
  dayStart: Date;
  startHour: number;
}) {
  const start = new Date(appt.starts_at);
  const end = new Date(appt.ends_at);
  const dayStartMs = new Date(dayStart);
  dayStartMs.setHours(startHour, 0, 0, 0);

  const offsetMin = Math.max(0, (start.getTime() - dayStartMs.getTime()) / 60_000);
  const durationMin = Math.max(SLOT_MINUTES, (end.getTime() - start.getTime()) / 60_000);
  const top = (offsetMin / SLOT_MINUTES) * SLOT_PX;
  const height = (durationMin / SLOT_MINUTES) * SLOT_PX;

  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: appt.id,
  });

  const statusColor: Record<string, string> = {
    pending: "bg-muted text-foreground",
    confirmed: "bg-secondary text-secondary-foreground",
    completed: "bg-primary text-primary-foreground",
    canceled: "bg-destructive/80 text-destructive-foreground line-through",
    no_show: "bg-destructive text-destructive-foreground",
  };

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      className={[
        "absolute left-1 right-1 rounded-md p-1 text-[10px] cursor-grab overflow-hidden shadow-sm",
        statusColor[appt.status] ?? "bg-card",
        isDragging ? "opacity-50 z-50" : "",
      ].join(" ")}
      style={{
        top,
        height,
        transform: CSS.Translate.toString(transform),
      }}
    >
      <div className="font-semibold truncate">{appt.client?.name ?? "Cliente"}</div>
      <div className="truncate">{appt.service?.name ?? "Serviço"}</div>
      <div className="opacity-80">{formatMoney(appt.price)}</div>
    </div>
  );
}
