import { AVISO_FORMATO_REAIS, centavosDoCampo } from "@/lib/financeiro/dinheiro";
import {
  DATA_ATE_HOJE,
  type DadosDoLancamento,
  type FormaDoLancamento,
} from "@/lib/financeiro/lancamentos";

export type CamposDoLancamento = {
  valor: string;
  dia: string;
  forma: FormaDoLancamento | "";
  categoria: string;
  descricao: string;
};

/** O que falta para enviar, ou os dados prontos. O banco confere de novo. */
export function lerCampos(c: CamposDoLancamento, hoje: string): string | DadosDoLancamento {
  const valorCents = centavosDoCampo(c.valor);
  if (valorCents !== null && Number.isNaN(valorCents)) return AVISO_FORMATO_REAIS;
  if (valorCents === null || valorCents <= 0) return "Informe um valor maior que zero.";
  if (!c.dia || c.dia > hoje) return DATA_ATE_HOJE;
  if (!c.forma) return "Escolha a forma.";
  return {
    valorCents,
    dia: c.dia,
    forma: c.forma,
    categoria: c.categoria || null,
    descricao: c.descricao.trim(),
  };
}
