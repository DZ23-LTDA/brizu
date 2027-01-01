/**
 * Trocar o profissional (ou o serviço) de um atendimento quando o valor ou a duração do cadastro muda: o banco não grava
 * e pergunta (VALOR_DIFERENTE, migração 20261124003443). O preço combinado com o cliente só muda com a escolha da equipe.
 */
import type { Database } from "@/integrations/supabase/types";

/** O que o banco responde em `troca`. Valores em reais. */
export type TrocaDeValor = {
  valor_atual: number;
  atual_a_confirmar: boolean;
  valor_novo: number;
  tipo_novo: string;
  /** falso com pacote, resgate, comanda ou pagamento em andamento: aí o preço não está em jogo */
  muda_valor: boolean;
  minutos_atual: number;
  minutos_novo: number;
  muda_minutos: boolean;
  /** pago online que ainda vale para o atendimento */
  pago: number;
};

export type EscolhaDoValor = { valor: "manter" | "usar"; visto: TrocaDeValor };

/** Manda junto tudo o que a pessoa viu: se algo mudou no meio, o banco pergunta de novo. */
export function argumentosDaEscolha(
  escolha: EscolhaDoValor | undefined,
): Pick<Database["public"]["Functions"]["brizu_mover_atendimento"]["Args"], "_valor" | "_visto"> {
  return escolha ? { _valor: escolha.valor, _visto: escolha.visto } : {};
}

/** A mesma regra do banco: vale a duração do destino só quando o cadastro dos dois é diferente. */
export function minutosDepoisDaTroca(
  doAtendimento: number,
  cadastroAtual: number | undefined,
  cadastroNovo: number | undefined,
): number {
  return cadastroNovo && cadastroNovo > 0 && cadastroNovo !== cadastroAtual
    ? cadastroNovo
    : doAtendimento;
}
