// Sprint 3 — Week view with drag-and-drop reschedule (dnd-kit).
// Slot-based grid: 15-minute slots, 8h–22h, columns = days of the week.

import { quemNoHorario } from "@/components/agenda/quem-no-horario";
import { useArrastoNaAgenda } from "@/hooks/use-arrasto-na-agenda";
import { precoDoAtendimento } from "@/lib/agenda/valor-do-servico";
import { diaNaLoja, instanteNaLojaMinutos, rotuloDia, somarDias } from "@/lib/shop-clock";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { StickyNote } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  MENSAGEM_TENTE_DE_NOVO,
  argumentosDoVisto,
  ehConflitoGoogle,
  ehForaDoExpediente,
  erroDeImpasse,
  mensagemDoMover,
  type RespostaMover,
  type VistoNaTela,
} from "@/lib/agenda-acoes";
import {
  ConfirmarConflitoGoogle,
  type MotivoDoAviso,
} from "@/components/agenda/confirmar-conflito-google";
import { ROTULO_SELO } from "@/components/agenda/selos-agendamento";
import { getStatusDef, toUiStatus } from "@/lib/appointment-status";
import { cn } from "@/lib/utils";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * Um movimento da Semana, guardado para repetir depois de um aviso (agenda do Google
 * ou fora do expediente).
 */
type PedidoDeMoverNaSemana = {
  aptId: string;
  prof: string;
  inicio: string;
  loja: string;
  /** número do arraste: só o mais recente pode abrir (e confirmar) o aviso */
  tentativa: number;
  /** os avisos que a equipe já confirmou para ESTE movimento */
  confirmados: Record<MotivoDoAviso, boolean>;
  visto: VistoNaTela;
};

export type WeekAppt = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  /** "Chegou" sai daqui, como no Dia (toUiStatus) */
  checked_in_at?: string | null;
  preco_a_confirmar?: boolean;
  price: number;
  professional_id: string | null;
  service: { name: string } | null;
  client: { name: string; observacao?: { texto: string } | null } | null;
  /** R61: quem é atendido, quando não é o dono da ficha */
  atendido_nome?: string | null;
};

function horaDoSlot(startHour: number, slotIdx: number): string {
  const min = startHour * 60 + slotIdx * SLOT_MINUTES;
  return `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

const SLOT_MINUTES = 15;
// Defaults SÃO SÓ fallback de segurança — a Agenda passa startHour/endHour reais
// derivados de business_hours via computeWeekHours().
const DEFAULT_DAY_START_HOUR = 8;
const DEFAULT_DAY_END_HOUR = 22;
const SLOT_PX = 14;
/** Abaixo disto (15 min) até a linha única precisa de altura menor. */
const ALTURA_DA_LINHA_NORMAL = 26;
/** Cartão baixo: abaixo disto, uma linha (cliente e situação). */
const ALTURA_DE_DUAS_LINHAS = 42;
/** A partir disto cabem cliente, serviço e situação com valor. */
const ALTURA_DE_TRES_LINHAS = 60;
/** R61: com a linha "por Ana", o cartão inteiro tem quatro linhas */
const ALTURA_COM_QUEM_AGENDOU = 76;

export function WeekView({
  appointments,
  weekStartISO,
  shopId,
  fuso,
  startHour = DEFAULT_DAY_START_HOUR,
  endHour = DEFAULT_DAY_END_HOUR,
  onReload,
  onApptClick,
  onSlotClick,
}: {
  /** clique no cartão: abre o detalhe (o mesmo do Dia) */
  onApptClick?: (appointmentId: string) => void;
  /** clique em espaço vazio: dia (data da loja) e horário "HH:MM" */
  onSlotClick?: (day: string, time: string) => void;
  appointments: WeekAppt[];
  /** domingo da semana (data pura, relógio da loja) */
  weekStartISO: string;
  shopId: string;
  /** o fuso da loja (shops.timezone): a grade, o dia de cada cartão e o horário ao soltar */
  fuso: string;
  /** Hora de abertura da grade (0–24). Vem de business_hours, união da semana. */
  startHour?: number;
  /** Hora de fechamento (0–24, 24 = meia-noite do dia seguinte). */
  endHour?: number;
  onReload: () => void;
}) {
  // no celular o arraste fica desligado (brigaria com a rolagem): remarca-se pelo detalhe
  const arrasta = useArrastoNaAgenda();
  const sensorDeArraste = useSensor(PointerSensor, { activationConstraint: { distance: 4 } });
  const sensors = useSensors(...(arrasta ? [sensorDeArraste] : []));
  /*
   * Ao soltar um arraste, o navegador dispara um clique no próprio cartão: sem
   * esta guarda, mover um agendamento abria o detalhe dele. O clique que vem
   * logo depois de um arraste é ignorado.
   */
  const fimDoArrasteRef = useRef(0);
  // movimento que pede a confirmação de um aviso (agenda do Google ou fora do
  // expediente): a equipe decide
  const [moverAviso, setMoverAviso] = useState<{
    p: PedidoDeMoverNaSemana;
    motivo: MotivoDoAviso;
  } | null>(null);
  // loja em vigor AGORA, conferida antes de repetir um movimento
  const lojaRef = useRef(shopId);
  lojaRef.current = shopId;
  // conta os arrastes (ver PedidoDeMoverNaSemana.tentativa)
  const tentativaRef = useRef(0);
  // trocar de loja esquece o aviso pendente
  useEffect(() => {
    setMoverAviso(null);
  }, [shopId]);
  const cliqueNoCartao = onApptClick
    ? (id: string) => {
        if (Date.now() - fimDoArrasteRef.current < 400) return;
        onApptClick(id);
      }
    : undefined;

  const slotsPerDay = Math.max(1, ((endHour - startHour) * 60) / SLOT_MINUTES);

  // as 7 colunas são datas puras da loja
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => somarDias(weekStartISO, i)),
    [weekStartISO],
  );

  async function handleDragEnd(e: DragEndEvent) {
    fimDoArrasteRef.current = Date.now();
    if (!e.over) return;
    const aptId = String(e.active.id);
    const [dayIdx, slotIdx] = String(e.over.id).split(":").map(Number);
    const apt = appointments.find((a) => a.id === aptId);
    if (!apt || !apt.professional_id) return;

    // horário da célula no relógio da loja (o navegador pode estar em outro fuso)
    const newStart = instanteNaLojaMinutos(
      days[dayIdx],
      startHour * 60 + slotIdx * SLOT_MINUTES,
      fuso,
    );
    tentativaRef.current += 1;
    await mover({
      aptId,
      prof: apt.professional_id,
      inicio: newStart.toISOString(),
      loja: shopId,
      tentativa: tentativaRef.current,
      confirmados: { google: false, expediente: false },
      visto: { profissional: apt.professional_id, inicio: apt.starts_at },
    });
  }

  /*
   * O mesmo caminho do arrastar no Dia: brizu_mover_atendimento (migração
   * 20261124001940). Antes chamava reschedule_appointment_safe, que só o
   * service_role executa: arrastar na Semana dava "permission denied" pelo
   * navegador. A função confere a equipe, o choque de horário, a reserva de
   * pagamento e o bloqueio no banco (a duração é a do atendimento) e grava o
   * histórico. Conflito só com a agenda do Google do profissional (decisão E1,
   * 20261124002320) ou horário fora do expediente da loja (decisão E2,
   * 20261124002370): pergunta à equipe e, confirmando, move mesmo assim.
   */
  async function mover(p: PedidoDeMoverNaSemana) {
    const aptId = p.aptId;
    // só o arraste mais recente recarrega a grade: a resposta atrasada de um
    // anterior ainda avisa, mas recarregar desmontaria a Semana e apagaria o aviso
    // pendente do mais recente (que recarrega quando terminar)
    const recarregar = () => {
      if (p.tentativa === tentativaRef.current) onReload();
    };
    let r: RespostaMover;
    try {
      const { data, error } = await supabase.rpc("brizu_mover_atendimento", {
        _appointment_id: aptId,
        _professional_id: p.prof,
        _starts_at: p.inicio,
        _confirmar_google: p.confirmados.google,
        _confirmar_expediente: p.confirmados.expediente,
        ...argumentosDoVisto(p.visto),
      });
      if (error || !data) throw error ?? new Error("resposta vazia");
      r = data as RespostaMover;
    } catch (e) {
      toast.error(
        erroDeImpasse(e)
          ? MENSAGEM_TENTE_DE_NOVO
          : "Não foi possível mover o agendamento. Confira a conexão.",
      );
      recarregar();
      return;
    }
    const motivo: MotivoDoAviso | null = r.ok
      ? null
      : ehForaDoExpediente(r.code)
        ? "expediente"
        : ehConflitoGoogle(r.code)
          ? "google"
          : null;
    if (motivo && !p.confirmados[motivo]) {
      // nada mudou: a equipe decide no aviso. Só o arraste mais recente pergunta;
      // o de um arraste anterior que responda atrasado é ignorado (não gravou nada,
      // e recarregar aqui desmontaria a Semana e apagaria o aviso do mais recente)
      if (p.tentativa === tentativaRef.current) setMoverAviso({ p, motivo });
      return;
    }
    if (!r.ok) {
      toast.error(mensagemDoMover(r.code, fuso, r.ate));
      recarregar();
      return;
    }
    toast.success("Reagendado");
    // Best-effort Google Calendar sync.
    try {
      const { syncAppointmentToGoogle } = await import("@/lib/google/google-calendar.functions");
      void syncAppointmentToGoogle({ data: { appointmentId: aptId } }).catch(() => {});
    } catch {
      /* ignore */
    }
    recarregar();
  }

  return (
    <DndContext
      sensors={sensors}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        fimDoArrasteRef.current = Date.now();
      }}
    >
      <ConfirmarConflitoGoogle
        aberto={moverAviso !== null}
        acao="mover"
        motivo={moverAviso?.motivo}
        lojaId={moverAviso?.p.loja}
        onCancelar={() => {
          setMoverAviso(null);
          onReload();
        }}
        onConfirmar={() => {
          const aviso = moverAviso;
          setMoverAviso(null);
          if (!aviso) return;
          const { p, motivo } = aviso;
          if (lojaRef.current !== p.loja || p.tentativa !== tentativaRef.current) {
            toast.error("A agenda mudou no meio da operação. O agendamento não foi movido.");
            onReload();
            return;
          }
          // o MESMO movimento, com mais este aviso confirmado
          void mover({ ...p, confirmados: { ...p.confirmados, [motivo]: true } });
        }}
      />
      <div className="border border-border rounded-md overflow-auto">
        <div className="grid" style={{ gridTemplateColumns: `60px repeat(7, minmax(120px, 1fr))` }}>
          {/* Header */}
          <div className="sticky top-0 bg-card z-10 border-b border-border" />
          {days.map((d, i) => (
            <div
              key={i}
              className="sticky top-0 bg-card z-10 border-b border-l border-border px-2 py-2 text-xs font-medium text-center"
            >
              {rotuloDia(d)}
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
              appointments={appointments.filter((a) => diaNaLoja(a.starts_at, fuso) === day)}
              fuso={fuso}
              onApptClick={cliqueNoCartao}
              onSlotClick={onSlotClick}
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
          className="text-xs text-muted-foreground px-1 text-right"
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
  fuso,
  onApptClick,
  onSlotClick,
}: {
  day: string;
  dayIdx: number;
  startHour: number;
  slotsPerDay: number;
  appointments: WeekAppt[];
  fuso: string;
  onApptClick?: (appointmentId: string) => void;
  onSlotClick?: (day: string, time: string) => void;
}) {
  /*
   * Quarto de hora com algum atendimento (menos cancelado), como no Dia:
   * qualquer interseção conta (um cartão às 09:07 cobre parte do 09:00). A
   * célula ocupada não abre novo agendamento por cima.
   */
  const inicioDoDia = instanteNaLojaMinutos(day, startHour * 60, fuso).getTime();
  const ocupado = (slotIdx: number) =>
    appointments.some((a) => {
      if (a.status === "canceled") return false;
      const ini = (new Date(a.starts_at).getTime() - inicioDoDia) / 60_000;
      const fim = Math.max(
        ini + SLOT_MINUTES,
        (new Date(a.ends_at).getTime() - inicioDoDia) / 60_000,
      );
      return ini < (slotIdx + 1) * SLOT_MINUTES && fim > slotIdx * SLOT_MINUTES;
    });
  return (
    <div className="relative border-l border-border">
      {Array.from({ length: slotsPerDay }, (_, slotIdx) => (
        <SlotCell
          key={slotIdx}
          day={day}
          dayIdx={dayIdx}
          slotIdx={slotIdx}
          time={horaDoSlot(startHour, slotIdx)}
          onSlotClick={ocupado(slotIdx) ? undefined : onSlotClick}
        />
      ))}
      {appointments.map((a) => (
        <ApptBlock
          key={a.id}
          appt={a}
          dayStart={day}
          startHour={startHour}
          fuso={fuso}
          onApptClick={onApptClick}
        />
      ))}
    </div>
  );
}

function SlotCell({
  day,
  dayIdx,
  slotIdx,
  time,
  onSlotClick,
}: {
  day: string;
  dayIdx: number;
  slotIdx: number;
  time: string;
  onSlotClick?: (day: string, time: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${dayIdx}:${slotIdx}` });
  const classes = cn(
    "block w-full border-b border-border/40",
    slotIdx % 4 === 3 && "border-b-border",
    isOver && "bg-primary/10",
  );
  // sem quem crie (só leitura), a célula fica só como alvo do arrastar
  if (!onSlotClick) return <div ref={setNodeRef} className={classes} style={{ height: SLOT_PX }} />;
  return (
    <button
      ref={setNodeRef}
      type="button"
      // fora do Tab: seriam centenas de paradas na semana; pelo teclado, o
      // "Novo agendamento" do topo da Agenda cria do mesmo jeito
      tabIndex={-1}
      aria-label={`Novo agendamento em ${rotuloDia(day)} às ${time}`}
      onClick={() => onSlotClick(day, time)}
      className={cn(
        classes,
        "hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
      style={{ height: SLOT_PX }}
    />
  );
}

function ApptBlock({
  appt,
  dayStart,
  startHour,
  fuso,
  onApptClick,
}: {
  appt: WeekAppt;
  dayStart: string;
  startHour: number;
  fuso: string;
  onApptClick?: (appointmentId: string) => void;
}) {
  const doRamo = useTextoDoRamo();
  const start = new Date(appt.starts_at);
  const end = new Date(appt.ends_at);
  // início da grade do dia no relógio da loja
  const dayStartMs = instanteNaLojaMinutos(dayStart, startHour * 60, fuso);

  const offsetMin = Math.max(0, (start.getTime() - dayStartMs.getTime()) / 60_000);
  const durationMin = Math.max(SLOT_MINUTES, (end.getTime() - start.getTime()) / 60_000);
  const top = (offsetMin / SLOT_MINUTES) * SLOT_PX;
  const height = (durationMin / SLOT_MINUTES) * SLOT_PX;
  const quem = quemNoHorario(appt, doRamo("Cliente"));

  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: appt.id,
  });

  // as mesmas cores e o mesmo nome de situação do Dia (tokens --status-*,
  // src/lib/appointment-status.ts); a situação vai em texto, não só na cor
  const situacao = getStatusDef(toUiStatus(appt.status, appt.checked_in_at));

  return (
    <button
      ref={setNodeRef}
      type="button"
      {...listeners}
      {...attributes}
      onClick={() => onApptClick?.(appt.id)}
      data-atendimento={appt.id}
      data-testid="agenda-semana-appt"
      data-status={situacao.status}
      className={cn(
        "absolute left-1 right-1 overflow-hidden rounded-md border px-1 text-left text-xs shadow-sm cursor-grab",
        height >= ALTURA_DE_DUAS_LINHAS
          ? "py-1"
          : height >= ALTURA_DA_LINHA_NORMAL
            ? "py-0.5"
            : "py-0 leading-3",
        situacao.bgClass,
        situacao.borderClass,
        situacao.colorClass,
        situacao.status === "canceled" && "line-through",
        isDragging && "z-50 opacity-50",
      )}
      style={{
        top,
        height,
        transform: CSS.Translate.toString(transform),
      }}
    >
      {/* o nome do botão é o próprio conteúdo (WCAG 2.5.3): o que não cabe fica só para
          o leitor de tela, e os separadores visuais não entram no nome */}
      <span className={height < ALTURA_DE_DUAS_LINHAS ? "flex gap-1" : "block"}>
        <span
          className={cn(
            "font-semibold truncate",
            height < ALTURA_DE_DUAS_LINHAS ? "min-w-0" : "block",
          )}
        >
          {quem.principal}
          <span className="sr-only">,</span>
        </span>{" "}
        {quem.por && (
          <span
            className={height >= ALTURA_COM_QUEM_AGENDOU ? "block truncate text-[11px]" : "sr-only"}
          >
            por {quem.por}
            <span className="sr-only">,</span>
          </span>
        )}
        {height >= ALTURA_DE_TRES_LINHAS && (
          <>
            <span className="block truncate">
              {appt.service?.name ?? "Serviço"}
              <span className="sr-only">,</span>
            </span>{" "}
          </>
        )}
        <span className={height < ALTURA_DE_DUAS_LINHAS ? "shrink-0" : "block truncate"}>
          {height < ALTURA_DE_DUAS_LINHAS && <span aria-hidden="true">· </span>}
          {situacao.label}
          <span className={height < ALTURA_DE_DUAS_LINHAS ? "sr-only" : undefined}>
            <span aria-hidden="true"> · </span>
            <span className="sr-only">,</span> {precoDoAtendimento(appt)}
          </span>
          {appt.client?.observacao && (
            <span title={ROTULO_SELO.observacao} data-selo="observacao">
              <StickyNote className="ml-1 inline h-3 w-3" aria-hidden="true" />
              <span className="sr-only">, {ROTULO_SELO.observacao}</span>
            </span>
          )}
        </span>
        {/* escondido vai para o fim: o nome começa pelo que se vê (comando de voz) */}
        {height < ALTURA_DE_TRES_LINHAS && (
          <span className="sr-only">, {appt.service?.name ?? "Serviço"}</span>
        )}
      </span>
    </button>
  );
}
