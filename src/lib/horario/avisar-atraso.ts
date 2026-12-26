/**
 * "Avisar que vou atrasar": abre a conversa com a loja já com a mensagem pronta.
 * Só existe quando a loja tem WhatsApp (celular) e só no DIA do horário, no
 * relógio da loja. Não grava nada na agenda: a loja recebe uma conversa, como
 * se o cliente tivesse escrito.
 */
import { numeroDoWhatsApp } from "@/lib/loja/contato-loja";

function diaNoFuso(instante: Date, fuso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: fuso,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instante);
}

function horaNoFuso(instante: Date, fuso: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: fuso,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instante);
}

export function linkDeAtraso(entrada: {
  telefone: string | null | undefined;
  /** ISO do início do horário */
  inicio: string;
  fuso: string;
  agora: Date;
}): string | null {
  // WhatsApp só para celular, como no resto do app
  const numero = numeroDoWhatsApp(entrada.telefone);
  if (!numero) return null;
  const inicio = new Date(entrada.inicio);
  if (Number.isNaN(inicio.getTime())) return null;
  let hoje: string;
  let dia: string;
  let hora: string;
  try {
    hoje = diaNoFuso(entrada.agora, entrada.fuso);
    dia = diaNoFuso(inicio, entrada.fuso);
    hora = horaNoFuso(inicio, entrada.fuso);
  } catch {
    return null; // fuso inválido: sem botão, nunca um horário errado
  }
  if (hoje !== dia) return null;
  const texto = `Olá! Vou me atrasar uns minutos para o meu horário das ${hora}.`;
  return `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
}
