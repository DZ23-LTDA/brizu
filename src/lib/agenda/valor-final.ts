/** O valor final de um atendimento "a partir de" ou "a combinar" (migração 20261124003200). */
import { MENSAGEM_LOJA_SOMENTE_LEITURA } from "@/lib/loja/loja-somente-leitura";
import { formatMoney } from "@/lib/reais";

export type AlvoDoValorFinal = {
  shopId: string;
  appointmentId: string;
  /** "Ana às 14:00 (Coloração)" */
  descricao: string;
  /** o preço mostrado ao cliente; 0 = a combinar */
  anunciado: number;
};

/** "1.250,50", "1250.50" e "R$ 80" viram número; vazio, negativo ou texto, null. */
export function lerValorDigitado(texto: string): number | null {
  const limpo = texto.replace(/^\s*R\$/i, "").replace(/\s/g, "");
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(limpo) || /^\d+(,\d{1,2})?$/.test(limpo)) {
    return Number(limpo.replace(/\./g, "").replace(",", "."));
  }
  return /^\d+\.\d{1,2}$/.test(limpo) ? Number(limpo) : null;
}

/** A recusa do banco em frase para a equipe. */
export function mensagemDoValorFinal(code: string, preco: number | null): string {
  switch (code) {
    case "ABAIXO_DO_ANUNCIADO":
      return `O valor final não pode ser menor que o anunciado ao cliente (${formatMoney(preco)}).`;
    case "PRECO_JA_CONFIRMADO":
      return `O valor deste atendimento já foi fixado em ${formatMoney(preco)}. Feche e conclua de novo.`;
    case "PAGAMENTO_EM_ANDAMENTO":
      return "O cliente está pagando online agora. Tente de novo em alguns minutos.";
    case "ESTADO_INVALIDO":
      return "Este atendimento não pode mais ser alterado: ele já foi encerrado.";
    case "LOJA_SOMENTE_LEITURA":
      return MENSAGEM_LOJA_SOMENTE_LEITURA;
    case "DADOS_INVALIDOS":
      return "Digite um valor em reais, até R$ 999.999,99.";
    default:
      return "Atendimento não encontrado ou sem acesso.";
  }
}
