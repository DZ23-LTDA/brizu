import { DEFAULT_TZ } from "@/lib/datetime";
import { soDigitos } from "@/lib/phone";

export function formatMoney(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Valor em centavos (como o banco guarda) → "R$ 1.234,56". Único lugar da conversão. */
export function formatCents(cents: number | null | undefined): string {
  return formatMoney(Number(cents ?? 0) / 100);
}

/**
 * Link do WhatsApp (wa.me): só os dígitos do telefone e o texto codificado.
 * Sem telefone, abre o WhatsApp para o usuário escolher o contato.
 */
export function linkWhatsApp(telefone: string | null | undefined, texto?: string): string {
  const digitos = soDigitos(telefone);
  const q = texto ? `?text=${encodeURIComponent(texto)}` : "";
  return `https://wa.me/${digitos}${q}`;
}

/*
 * Data e hora no fuso da plataforma (DEFAULT_TZ), nunca no de quem renderiza:
 * no servidor (UTC) um atendimento das 14:00 saía "17:00", e quem abre o painel
 * fora de Brasília via outra hora. Contrato atual: toda loja em
 * America/Sao_Paulo. A migração 20261124001480 garante isso para loja nova e
 * para mudança de fuso (gatilho) e, sem divergência, valida as existentes
 * (CHECK). Loja antiga divergente fica listada no WARNING do deploy para
 * conciliar (risco R9 do plano) — até lá ela vê horários de Brasília no
 * painel. Fuso por loja nas telas é a correção 5 do diagnóstico de
 * desemaranho ("relógio da loja"). Data pura ("2026-11-27") é
 * dia de calendário e não passa por fuso (new Date a leria como meia-noite
 * UTC = dia anterior aqui).
 */
const DATA_PURA = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Fuso da loja; nulo, vazio ou inválido (coluna sem valor, dado legado) cai no padrão. */
function fusoValido(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TZ;
  }
}

export function formatDateBR(d: Date | string, tz?: string | null): string {
  if (typeof d === "string") {
    const m = DATA_PURA.exec(d);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  }
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleDateString("pt-BR", { timeZone: fusoValido(tz) });
}

/** Hora de um instante (timestamp). Data pura não tem hora: devolve "". */
export function formatTimeBR(d: Date | string, tz?: string | null): string {
  if (typeof d === "string" && DATA_PURA.test(d)) return "";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: fusoValido(tz),
  });
}

export function formatPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 7) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10)
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

/**
 * Só os dígitos, com contrato string estrito: valor que não é string lança
 * TypeError, como sempre lançou. Diferente de `soDigitos` (@/lib/phone), que
 * devolve "" para nulo.
 */
export function normalizePhone(raw: string): string {
  return raw.replace(/\D/g, "");
}

export function todayISO(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}
