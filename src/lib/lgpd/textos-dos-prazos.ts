/** Textos e leitura do campo dos prazos de retenção da LGPD (tela da plataforma). */
import {
  FALHA_PRAZO,
  MESES_MAXIMO,
  MESES_MINIMO,
  PRAZO_INVALIDO,
  PRAZO_SEM_PERMISSAO,
  type CategoriaDePrazo,
} from "@/lib/lgpd/prazos.functions";

export const SOBRE_A_CATEGORIA: Record<CategoriaDePrazo, { titulo: string; texto: string }> = {
  registros_tecnicos: {
    titulo: "Registros técnicos e consentimentos",
    texto:
      "Anamnese, fichas técnicas, procedimentos e consentimentos de um cliente cujos dados a loja apagou. Contado da data em que a loja apagou os dados.",
  },
  pedidos_lgpd_encerrados: {
    titulo: "Pedidos LGPD encerrados",
    texto:
      "Registro dos pedidos dos clientes já respondidos, recusados, cancelados ou encerrados. Contado da data da resposta.",
  },
};

/** Texto do campo em meses: inteiro dentro dos limites, ou null. */
export function mesesDoCampo(texto: string): number | null {
  const t = texto.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= MESES_MINIMO && n <= MESES_MAXIMO ? n : null;
}

/** "1 mês", "60 meses". */
export function quantosMeses(n: number): string {
  return n === 1 ? "1 mês" : `${n} meses`;
}

/** Sessão sem o segundo fator: recarregar a página faz a plataforma pedir o código. */
export const PRAZO_PEDE_SEGUNDO_FATOR =
  "Sua sessão precisa confirmar o segundo fator de novo. Recarregue a página para digitar o código.";

/** Só mensagens conhecidas chegam à tela; o resto vira a mensagem genérica. */
export function mensagemDoErroDePrazo(mensagem: string): string {
  if (mensagem === "mfa_required") return PRAZO_PEDE_SEGUNDO_FATOR;
  if ([PRAZO_SEM_PERMISSAO, PRAZO_INVALIDO, FALHA_PRAZO].includes(mensagem)) return mensagem;
  return FALHA_PRAZO;
}
