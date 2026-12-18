import { useArrastoNaAgenda } from "@/hooks/use-arrasto-na-agenda";
import {
  PX_PER_SLOT,
  SLOT_MIN,
  faixaDoIntervalo,
  posicaoDoAgora,
  slotPosition,
} from "@/components/agenda/grade-dia";
import { useEffect, useMemo, useState, useRef } from "react";
import { Cake, Crown, Repeat } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { UiAppointmentStatus } from "@/lib/appointment-status";
import type { AppointmentStatus } from "@/integrations/supabase/types-helpers";
import { formatMoney } from "@/lib/comum/format";
import {
  ROTULO_SELO,
  rotuloDuracao,
  selosDoCliente,
  type ClienteDoCartao,
  type Selo,
} from "@/components/agenda/selos-agendamento";

export type TimelineAppt = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: AppointmentStatus;
  price: number;
  professional_id: string | null;
  professional: { name: string } | null;
  service: { name: string } | null;
  client: ({ name: string; phone: string } & NonNullable<ClienteDoCartao>) | null;
};

export type TimelineBlock = {
  id: string;
  professional_id: string | null;
  starts_at: string;
  ends_at: string;
  title: string;
};

type Professional = { id: string; name: string };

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

const ROTULO_STATUS: Record<UiAppointmentStatus, string> = {
  pending: "Aguardando",
  confirmed: "Confirmado",
  arrived: "Chegou",
  completed: "Finalizado",
  canceled: "Cancelado",
  no_show: "Faltou",
};

const ICONE_SELO: Record<Selo, typeof Cake> = {
  aniversario_hoje: Cake,
  aniversario_semana: Cake,
  frequente: Repeat,
  clube: Crown,
};

/** Relógio que se atualiza sozinho a cada minuto (linha "agora"). */
function useAgora(): Date {
  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setAgora(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  return agora;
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
  intervalo,
  clubeLigado = false,
  lojaId = null,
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
  /** Intervalo do expediente (almoço) no dia exibido, HH:MM (business_hours.break_*). */
  intervalo?: { inicio: string; fim: string } | null;
  /** O plano da loja inclui o clube de assinatura (selo de assinante). */
  clubeLigado?: boolean;
  /** loja da agenda (selos só com assinatura e visita desta loja) */
  lojaId?: string | null;
}) {
  const agora = useAgora();
  const arrasta = useArrastoNaAgenda();
  const linhaAgora = posicaoDoAgora(agora, date, startHour, endHour);
  const faixaIntervalo = faixaDoIntervalo(intervalo, date, startHour, endHour);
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

  // onde o cartão cai na grade; `null` = fora do horário desenhado
  const faixaDoCartao = (a: TimelineAppt) => {
    const top = slotPosition(a.starts_at, date, startHour);
    const height = Math.max(PX_PER_SLOT, slotPosition(a.ends_at, date, startHour) - top);
    return top + height < 0 || top > colHeight ? null : { top, height };
  };
  // o atalho vai aos que estão de pé; cancelado continua alcançável pelo Tab
  const temCartao = appointments.some(
    (a) =>
      a.status !== "canceled" &&
      cols.some((c) => c.id === (a.professional_id ?? "none")) &&
      faixaDoCartao(a),
  );
  // há um botão a cada quarto de hora antes dos cartões: o teclado e o leitor
  // de tela ganham um atalho (visível só com o foco) direto para o primeiro
  const area = useRef<HTMLDivElement>(null);

  return (
    <div ref={area} className="relative min-w-0">
      {temCartao && (
        <button
          type="button"
          onClick={() =>
            area.current
              ?.querySelector<HTMLElement>('button[data-status]:not([data-status="canceled"])')
              ?.focus()
          }
          className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-30 focus:rounded-md focus:bg-gold focus:px-4 focus:py-2 focus:font-bold focus:text-gold-foreground"
        >
          Ir para os agendamentos do dia
        </button>
      )}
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
                <div className="h-10 border-b border-border px-3 flex items-center justify-between gap-2 font-medium text-sm sticky top-0 bg-card z-10">
                  <span className="truncate">{prof.name}</span>
                  {/* agendamentos do dia, sem os cancelados */}
                  <span
                    className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-foreground"
                    aria-label={`${profAppts.filter((a) => a.status !== "canceled").length} agendamentos no dia`}
                    data-testid="agenda-contagem"
                  >
                    {profAppts.filter((a) => a.status !== "canceled").length}
                  </span>
                </div>
                <div className="relative" style={{ height: colHeight }}>
                  {/* Click grid */}
                  {labels.map((t, i) => {
                    // horário coberto por um agendamento (mesma conta da posição do
                    // cartão): quem opera ali é o cartão; o fundo sai do teclado e
                    // do leitor de tela para não anunciar "novo agendamento"
                    const ocupado = profAppts.some((a) => {
                      if (a.status === "canceled") return false;
                      const topo = slotPosition(a.starts_at, date, startHour);
                      const fim = Math.max(
                        topo + PX_PER_SLOT,
                        slotPosition(a.ends_at, date, startHour),
                      );
                      // qualquer interseção com o quarto de hora (cartão às 09:07 cobre parte
                      // do 09:00)
                      return topo < (i + 1) * PX_PER_SLOT && fim > i * PX_PER_SLOT;
                    });
                    return (
                      <button
                        key={t}
                        type="button"
                        // grade densa de 15 em 15 min: 24 px (mínimo AA) em vez de 44, senão o dia
                        // dobra de altura. Exceção aprovada porque o mesmo gesto tem alvo grande: o botão "Novo"
                        // (44 px) abre o diálogo com horário e profissional
                        data-alvo-denso
                        // sem nome, o leitor de tela anunciava só "botão" em cada quarto de hora
                        aria-label={
                          ocupado || !onSlotClick
                            ? undefined
                            : `Novo agendamento às ${t}${prof.name ? ` com ${prof.name}` : ""}`
                        }
                        // sem onSlotClick (só leitura) o fundo não é ação para ninguém
                        aria-hidden={ocupado || !onSlotClick || undefined}
                        tabIndex={ocupado || !onSlotClick ? -1 : undefined}
                        // ocupado: o clique no fundo não abre novo agendamento por cima.
                        // O arrasto continua: soltar sobre o próprio horário é como se
                        // adianta um agendamento em 15 min, e o servidor confere conflito
                        onClick={() => {
                          if (!ocupado) onSlotClick?.(prof.id, t);
                        }}
                        onDragOver={(e) => {
                          if (onApptMove) e.preventDefault();
                        }}
                        onDrop={(e) => {
                          const id = e.dataTransfer.getData("text/appt");
                          if (id && onApptMove) onApptMove(id, prof.id, t);
                        }}
                        className={cn(
                          "absolute left-0 right-0 transition",
                          !ocupado && onSlotClick && "hover:bg-primary/5",
                          i % 4 === 0 ? "border-t border-border" : "border-t border-border/30",
                        )}
                        style={{ top: i * PX_PER_SLOT, height: PX_PER_SLOT }}
                      />
                    );
                  })}

                  {/* Intervalo (almoço): hachurado como bloqueio, sem bloquear o clique */}
                  {faixaIntervalo && (
                    <div
                      className="faixa-bloqueio absolute left-1 right-1 overflow-hidden rounded border border-status-neutro/40 px-1.5 py-0.5 text-xs leading-tight pointer-events-none"
                      style={{ top: faixaIntervalo.top, height: faixaIntervalo.height }}
                      data-testid="agenda-intervalo"
                    >
                      <span className="block truncate rounded bg-status-neutro-bg px-1 font-medium text-status-neutro-fg">
                        Intervalo
                      </span>
                    </div>
                  )}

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
                    const faixa = faixaDoCartao(a);
                    if (!faixa) return null;
                    const { top, height } = faixa;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        draggable={Boolean(onApptMove) && arrasta}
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
                        data-atendimento={a.id}
                        data-status={a.status}
                        className={cn(
                          "absolute left-1 right-1 overflow-hidden rounded border text-left px-2 text-xs hover:shadow-md transition cursor-grab active:cursor-grabbing",
                          height >= ALTURA_DO_CARTAO_INTEIRO ? "py-1" : "py-0.5",
                          STATUS_SHELL[a.status],
                          a.status === "canceled" && "line-through",
                        )}
                        style={{ top: Math.max(0, top), height, zIndex: 5 }}
                      >
                        <CartaoConteudo
                          altura={height}
                          appt={a}
                          dia={date}
                          clubeLigado={clubeLigado}
                          lojaId={lojaId}
                        />
                      </button>
                    );
                  })}
                  {/* Agora (relógio da loja), atualiza sozinho a cada minuto */}
                  {linhaAgora !== null && (
                    <div
                      className="pointer-events-none absolute left-0 right-0 z-[6] border-t-2 border-destructive"
                      style={{ top: linhaAgora }}
                      data-testid="agenda-agora"
                      aria-hidden="true"
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

/** Três linhas (16 + 16 + 18 px) com a folga e a borda. */
const ALTURA_DO_CARTAO_INTEIRO = 60;
/** Duas linhas (cliente; situação, duração e valor). */
const ALTURA_DO_CARTAO_COMPACTO = 40;

/** Conteúdo do cartão: cliente e selos, serviço, e linha de status com duração e
 * preço. No cartão baixo o serviço fica só para o leitor de tela (e no detalhe):
 * no dia, a situação e o valor é que se precisa ver. No mais baixo, só o cliente. */
function CartaoConteudo({
  appt: a,
  altura,
  dia,
  clubeLigado,
  lojaId,
}: {
  appt: TimelineAppt;
  altura: number;
  dia: string;
  clubeLigado: boolean;
  lojaId: string | null;
}) {
  const selos = selosDoCliente(a.client, dia, clubeLigado, new Date(), lojaId);
  const duracao = rotuloDuracao(a.starts_at, a.ends_at);
  const texto = STATUS_TEXT[a.status];
  return (
    <>
      <div className="flex items-center gap-1">
        <span className={cn("truncate font-semibold", texto)}>{a.client?.name ?? "Cliente"}</span>
        {selos.map((s) => {
          const Icone = ICONE_SELO[s];
          return (
            <span
              key={s}
              title={ROTULO_SELO[s]}
              data-selo={s}
              className={cn("inline-flex shrink-0", texto)}
            >
              <Icone className="h-3 w-3" aria-hidden="true" />
              <span className="sr-only">{ROTULO_SELO[s]}</span>
            </span>
          );
        })}
      </div>
      {altura >= ALTURA_DO_CARTAO_INTEIRO && (
        <div className={cn("truncate font-medium", texto)}>{a.service?.name ?? "Serviço"}</div>
      )}
      <div
        className={
          altura >= ALTURA_DO_CARTAO_COMPACTO
            ? cn("flex items-center gap-1.5 truncate", texto)
            : "sr-only"
        }
      >
        <span className="shrink-0 rounded-sm border border-current px-1 text-[11px] font-semibold leading-4">
          {ROTULO_STATUS[a.status]}
        </span>
        {duracao && <span className="shrink-0">{duracao}</span>}
        {Number(a.price) > 0 && <span className="truncate">{formatMoney(Number(a.price))}</span>}
      </div>
      {/* escondido vai para o fim: o nome do botão começa pelo que se vê (comando de voz) */}
      {altura < ALTURA_DO_CARTAO_INTEIRO && (
        <div className="sr-only">{a.service?.name ?? "Serviço"}</div>
      )}
    </>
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
    { label: "Faltou", status: "no_show" },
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
