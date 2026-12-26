import { fusoValido } from "@/lib/comum/datetime";
import { soDigitos } from "@/lib/comum/phone";

export { formatCents, formatMoney } from "@/lib/reais";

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
 * Data e hora no fuso dito por quem chama (o da loja), nunca no de quem renderiza: no servidor
 * (UTC) um atendimento das 14:00 saía "17:00", e quem abre o painel longe da loja via outra hora.
 * Data pura ("2026-11-27") é dia de calendário e não passa por fuso (new Date a leria como
 * meia-noite UTC = dia anterior aqui): para ela, `dataPuraBR`.
 */
const DATA_PURA = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "2026-11-27" → "27/11/2026" (dia de calendário, sem fuso). */
export function dataPuraBR(dataISO: string): string {
  return dataISO.replace(DATA_PURA, "$3/$2/$1");
}

export function formatDateBR(d: Date | string, tz: string): string {
  if (typeof d === "string" && DATA_PURA.test(d)) return dataPuraBR(d);
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleDateString("pt-BR", { timeZone: fusoValido(tz) });
}

/** Hora de um instante (timestamp). Data pura não tem hora: devolve "". */
export function formatTimeBR(d: Date | string, tz: string): string {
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
 * TypeError, como sempre lançou. Diferente de `soDigitos` (@/lib/comum/phone), que
 * devolve "" para nulo.
 */
export function normalizePhone(raw: string): string {
  return raw.replace(/\D/g, "");
}
