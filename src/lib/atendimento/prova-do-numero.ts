/**
 * Confirmar o número ao marcar sem conta (3448): a página mostra um código e a pessoa o manda ao WhatsApp do estabelecimento.
 * Quem decide se a confirmação vale é o banco; aqui ficam o texto, a forma da resposta e o que o navegador guarda.
 */
import { z } from "zod";

const formaDaProva = z.object({
  pedido: z.string().uuid(),
  segredo: z.string().regex(/^[0-9a-f]{64}$/),
  codigo: z.string().regex(/^BZ-[2-9A-HJ-NP-Z]{8}$/),
  vence_em: z.string(),
  numero: z.string().regex(/^\d{8,15}$/),
});
export type ProvaDoNumero = z.infer<typeof formaDaProva>;

export function lerProva(valor: unknown): ProvaDoNumero | null {
  const lida = formaDaProva.safeParse(valor);
  return lida.success ? lida.data : null;
}

export type SituacaoDaProva =
  | "esperando"
  | "confirmada"
  | "outro_numero"
  | "sem_numero"
  | "vencida";

/** Leva a prova sem mexer no corpo: o pedido repetido continua igual e devolve a mesma reserva. */
export const CABECALHO_DA_PROVA = "Brizu-Prova";
export const cabecalhoDaProva = (p: Pick<ProvaDoNumero, "pedido" | "segredo">) =>
  `${p.pedido}.${p.segredo}`;

export function provaDoCabecalho(
  valor: string | null,
): Pick<ProvaDoNumero, "pedido" | "segredo"> | null {
  const [pedido, segredo] = (valor ?? "").split(".");
  const lida = formaDaProva.pick({ pedido: true, segredo: true }).safeParse({ pedido, segredo });
  return lida.success ? lida.data : null;
}

const PEDIDO_DA_PROVA = "confirmar meu telefone para marcar em";

/** Vai do celular da pessoa para o estabelecimento. Sem serviço, profissional nem horário. */
export const mensagemDaProva = (loja: string, codigo: string) =>
  `Olá! Quero ${PEDIDO_DA_PROVA} ${loja}. Código: ${codigo}\n\nSe não é você que está marcando, não envie.`;

/** Tem a forma do código. Se foi pedido de verdade, quem sabe é o banco (mesma expressão da 3448). */
export const temCodigoDeProva = (texto: string | null | undefined) =>
  /(?<![\p{L}\p{N}_])BZ-?[2-9A-HJ-NP-Z]{8}(?![\p{L}\p{N}_])/iu.test(texto ?? "");

/** A mensagem pronta da página, que não é conversa. "Meu cupom é BZ-ABCD2345" é, e continua no histórico da Sofia. */
export const ehMensagemDaProva = (texto: string | null | undefined) =>
  temCodigoDeProva(texto) && (texto ?? "").toLowerCase().includes(PEDIDO_DA_PROVA);

// o WhatsApp abre por cima e o celular pode recarregar a página: a prova sobrevive nesta aba. Sem telefone nem nome
const chave = (lojaId: string) => `brizu:prova-do-numero:${lojaId}`;

export function guardarProva(lojaId: string, prova: ProvaDoNumero): void {
  try {
    window.sessionStorage.setItem(chave(lojaId), JSON.stringify(prova));
  } catch {
    // sem armazenamento, a prova vale enquanto a página ficar aberta
  }
}

export function provaGuardada(lojaId: string): ProvaDoNumero | null {
  try {
    return lerProva(JSON.parse(window.sessionStorage.getItem(chave(lojaId)) ?? "null"));
  } catch {
    return null;
  }
}

export function esquecerProva(lojaId: string): void {
  try {
    window.sessionStorage.removeItem(chave(lojaId));
  } catch {
    // nada guardado
  }
}
