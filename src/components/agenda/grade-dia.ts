/**
 * Contas de posição da grade do Dia (TimelineDay), no relógio da loja:
 * slots de 15 min com 24 px (96 px por hora). Ficam fora do componente para
 * serem testáveis e para o arquivo do componente só exportar componentes.
 * `fuso` é o da loja (shops.timezone).
 */
import { FUSO_PLATAFORMA, dataValida, diaNaLoja, instanteNaLoja } from "@/lib/shop-clock";

export const SLOT_MIN = 15;
export const PX_PER_SLOT = 24; // 1.5 rem ~ 24px → 96px/hour

function minutesFromStart(iso: string, dateStr: string, startHour: number, fuso: string): number {
  const d = new Date(iso);
  // data inválida não derruba a grade (posição 0)
  if (!dataValida(dateStr)) return 0;
  // meia-noite do dia no relógio da loja (o navegador pode estar em outro fuso)
  const ref = instanteNaLoja(dateStr, "00:00", fuso);
  const diff = (d.getTime() - ref.getTime()) / 60000;
  return diff - startHour * 60;
}

export function slotPosition(
  iso: string,
  dateStr: string,
  startHour: number,
  fuso: string = FUSO_PLATAFORMA,
) {
  const m = minutesFromStart(iso, dateStr, startHour, fuso);
  return (m / SLOT_MIN) * PX_PER_SLOT;
}

/** Posição (px) da linha "agora" na grade do dia, ou null se o agora não está
 * no dia exibido (relógio da loja) ou fora do horário da grade. */
export function posicaoDoAgora(
  agora: Date,
  date: string,
  startHour: number,
  endHour: number,
  fuso: string = FUSO_PLATAFORMA,
): number | null {
  if (!dataValida(date) || diaNaLoja(agora.toISOString(), fuso) !== date) return null;
  const minutos = minutesFromStart(agora.toISOString(), date, startHour, fuso);
  const total = (endHour - startHour) * 60;
  if (minutos < 0 || minutos > total) return null;
  return (minutos / SLOT_MIN) * PX_PER_SLOT;
}

/**
 * Faixa de um bloqueio no dia mostrado, cortada na grade: férias que começaram
 * antes ocupam o dia inteiro, não milhares de pixels. `null` = fora do dia.
 */
export function faixaDoBloqueio(
  bloqueio: { starts_at: string; ends_at: string },
  date: string,
  startHour: number,
  alturaDaGrade: number,
  fuso: string = FUSO_PLATAFORMA,
): { top: number; height: number } | null {
  const top = Math.max(0, slotPosition(bloqueio.starts_at, date, startHour, fuso));
  const fim = Math.min(alturaDaGrade, slotPosition(bloqueio.ends_at, date, startHour, fuso));
  if (!(fim > top)) return null;
  return { top, height: Math.max(PX_PER_SLOT, fim - top) };
}

/** Faixa do intervalo (almoço) na grade: posição e altura em px, ou null. */
export function faixaDoIntervalo(
  intervalo: { inicio: string; fim: string } | null | undefined,
  date: string,
  startHour: number,
  endHour: number,
  fuso: string = FUSO_PLATAFORMA,
): { top: number; height: number } | null {
  if (!intervalo || !dataValida(date)) return null;
  const valido = (v: string) => {
    const m = /^(\d{2}):(\d{2})/.exec(v);
    return !!m && Number(m[1]) <= 23 && Number(m[2]) <= 59;
  };
  if (!valido(intervalo.inicio) || !valido(intervalo.fim)) return null;
  const ini = instanteNaLoja(date, intervalo.inicio.slice(0, 5), fuso).toISOString();
  const fim = instanteNaLoja(date, intervalo.fim.slice(0, 5), fuso).toISOString();
  const total = ((endHour - startHour) * 60 * PX_PER_SLOT) / SLOT_MIN;
  const top = Math.max(0, slotPosition(ini, date, startHour, fuso));
  const bottom = Math.min(total, slotPosition(fim, date, startHour, fuso));
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || bottom <= top) return null;
  return { top, height: bottom - top };
}
