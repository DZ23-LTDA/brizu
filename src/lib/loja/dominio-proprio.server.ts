/**
 * Conferir o domínio próprio (PLANO-BRIZU 1.232): só a dona principal pede; o domínio e o código saem
 * do banco pela sessão dela, o TXT é lido aqui, e só então o servidor marca.
 */
import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import type { DominiosDaLoja } from "@/lib/loja/dominio-proprio";
import { checkRateLimit } from "@/lib/infra/rate-limit.server";
import { conferirPosse, type Posse } from "@/lib/loja/posse-do-dominio.server";

export type Conferencia =
  | Posse
  | "nao_encontrado"
  | "codigo_vencido"
  | "sem_plano"
  | "muitas_tentativas";

const NAO_CONFERIU = "Não conseguimos conferir agora. Tente de novo.";

export async function conferirDominio(
  supabase: TypedSupabase,
  userId: string,
  shopId: string,
  id: string,
): Promise<Conferencia> {
  // antes de ler, consultar o DNS ou usar a chave de serviço
  const principal = await supabase.rpc("is_shop_primary_owner", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (principal.error || principal.data !== true) throw new Error(NAO_CONFERIU);
  const ler = async () => {
    const lista = await supabase.rpc("brizu_dominios_da_loja", { _shop_id: shopId });
    if (lista.error) {
      logger.warn("[dominio] leitura recusada", { codigo: lista.error.code });
      throw new Error(NAO_CONFERIU);
    }
    const dados = lista.data as unknown as DominiosDaLoja;
    return { noPlano: dados.no_plano, alvo: dados.dominios.find((d) => d.id === id) };
  };
  const { alvo } = await ler();
  if (!alvo) return "nao_encontrado";
  if (alvo.vencido) return "codigo_vencido";

  // cada conferência é uma consulta de DNS de dentro do servidor
  const limite = await checkRateLimit(`conferir-dominio:${shopId}`, 20, 3600);
  if (!limite.allowed) return "muitas_tentativas";

  const posse = await conferirPosse(alvo.dominio, alvo.codigo);
  if (posse !== "conferida") return posse;

  const marcado = await supabaseAdmin.rpc("brizu_dominio_verificado", {
    _ator: userId,
    _id: id,
    _codigo: alvo.codigo,
  });
  if (marcado.error) {
    logger.error("[dominio] não marcou como conferido", { codigo: marcado.error.code });
    throw new Error(NAO_CONFERIU);
  }
  if (marcado.data === true) return "conferida";

  // o banco recusou: algo mudou entre a leitura e a gravação
  const agora = await ler();
  if (!agora.alvo) return "nao_encontrado";
  if (agora.alvo.vencido) return "codigo_vencido";
  if (!agora.noPlano) return "sem_plano";
  throw new Error(NAO_CONFERIU);
}
