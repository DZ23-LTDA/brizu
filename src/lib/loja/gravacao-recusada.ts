import { supabase } from "@/integrations/supabase/client";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import {
  AVISO_CONTA_SO_LEITURA,
  AVISO_SEM_PERMISSAO,
  mensagemDeErroParaTela,
} from "@/lib/comum/mensagem-de-erro";
import { MENSAGEM_LOJA_SOMENTE_LEITURA } from "@/lib/loja/loja-somente-leitura";

const NADA_MUDOU =
  "Nada foi alterado: este registro não existe mais ou você não tem permissão para mudar. Atualize a página e confira.";
const SEM_CONFERIR =
  "Nada foi alterado, e não deu para conferir o motivo agora. Verifique a conexão e tente de novo.";

/**
 * O motivo de uma gravação feita com a sessão da pessoa não ter valido. A RLS que
 * barra no USING não dá erro: a alteração ou a exclusão muda ZERO linhas, e sem
 * conferir as linhas a tela diria que deu certo. Com o plano vencido, a frase é a
 * do modo de leitura (o aviso do topo do painel leva aos planos). Erro que não é de
 * permissão (registro repetido, sem conexão) é dito como é, mesmo com o plano vencido.
 */
export async function gravacaoRecusada(
  shopId: string,
  erro?: unknown,
): Promise<ErroComMensagemPronta> {
  const doErro = erro
    ? mensagemDeErroParaTela(erro, "Não foi possível salvar o registro.")
    : undefined;
  if (doErro && doErro !== AVISO_SEM_PERMISSAO && doErro !== AVISO_CONTA_SO_LEITURA)
    return new ErroComMensagemPronta(doErro);
  const { data: podeEscrever, error: naoConferiu } = await supabase.rpc("dz23_can_write", {
    _shop_id: shopId,
  });
  if (podeEscrever === false) return new ErroComMensagemPronta(MENSAGEM_LOJA_SOMENTE_LEITURA);
  return new ErroComMensagemPronta(doErro ?? (naoConferiu ? SEM_CONFERIR : NADA_MUDOU));
}
