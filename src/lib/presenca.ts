/**
 * "Responda 1 para confirmar que vai" (F27-2). Aqui só o texto: se a resposta
 * vale (lembrete recente, sem outra conversa depois) quem decide é o banco, em
 * brizu_confirmar_presenca, que reconhece os lembretes e esta resposta pelo
 * começo do texto ("Lembrete: você tem horário", "Presença confirmada").
 */

import { avisoDoFuso } from "@/lib/loja/fuso-da-loja";

const CONFIRMA = new Set(["1", "👍", "sim", "confirmo", "confirmado"]);

/** Mensagem que é só uma confirmação; qualquer palavra a mais segue para a Sofia. */
export function ehRespostaDeConfirmacao(texto: string | null | undefined): boolean {
  const limpo = (texto ?? "")
    // tom de pele e seletor de variação do 👍, e o enclausurado de "1️⃣"
    .replace(/[\p{Emoji_Modifier}️⃣]/gu, "")
    .trim()
    .replace(/[.!]+$/, "")
    .trim()
    .toLowerCase();
  return CONFIRMA.has(limpo);
}

/** "Presença confirmada para sex, 18/12 às 13:00, obrigado!" */
export function textoDaPresencaConfirmada(inicio: string, fuso: string): string {
  const quando = new Date(inicio);
  const formatar = (opcoes: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, ...opcoes }).format(quando);
  const dia = formatar({ weekday: "short" }).replace(".", "");
  const data = formatar({ day: "2-digit", month: "2-digit" });
  const hora = formatar({ hour: "2-digit", minute: "2-digit" });
  return `Presença confirmada para ${dia}, ${data} às ${hora}${avisoDoFuso(inicio, fuso)}, obrigado!`;
}
