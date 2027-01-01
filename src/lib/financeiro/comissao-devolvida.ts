import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import type { Comissao } from "@/lib/financeiro/comissoes";

const RECUSAS: Record<string, string> = {
  MOTIVO_INVALIDO: "Escreva o motivo, com até 300 letras.",
  MUDOU: "Esta comissão mudou e nada foi feito agora. Feche, confira a lista e tente de novo.",
  JA_TIRADA: "O valor desta comissão já está no saldo do profissional.",
  VALOR_INVALIDO: "Esta comissão não tem valor que possa ir para o saldo.",
};
const FALHOU = "Não foi possível confirmar. Tente de novo: nada é tirado duas vezes.";

/**
 * Serviço devolvido ao cliente (migração 20261124003559): a comissão pendente vai a zero; a paga vira saldo a descontar, e só a
 * dona desconta. Devolve a frase da recusa, ou nulo quando deu certo. Repetir com o mesmo motivo não faz de novo.
 */
export async function tirarComissaoDevolvida(
  comissao: Pick<Comissao, "id" | "situacao" | "centavos">,
  motivo: string,
): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc("brizu_tirar_comissao_devolvida", {
      _comissao_id: comissao.id,
      _situacao: comissao.situacao,
      _valor_cents: comissao.centavos,
      _motivo: motivo,
    });
    if (error) return mensagemDeErroParaTela(error, FALHOU);
    const r = data as { ok?: boolean; code?: string } | null;
    return r?.ok ? null : (RECUSAS[r?.code ?? ""] ?? FALHOU);
  } catch {
    return FALHOU;
  }
}
