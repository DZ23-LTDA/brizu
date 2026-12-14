/**
 * Exportação dos dados do titular (LGPD art. 18, II e V: acesso e
 * portabilidade). Regras, conteúdo e limite em
 * supabase/migrations/20261124002480_brizu_exportacao_dados_do_titular.sql.
 *
 *  - Não recebe parâmetro nenhum: o titular é SEMPRE a conta do JWT verificado
 *    (context.userId). Ninguém pede os dados de outra pessoa.
 *  - A função do banco só roda com service_role; ela aplica o limite (3 por
 *    hora) e registra o pedido em platform_audit_log (sem o conteúdo) na mesma
 *    transação. Falhou qualquer passo: nada sai.
 *  - O conteúdo nunca vai para o log.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/logger";
import { MARCA } from "@/lib/marca";
import { getClientIp } from "@/lib/rate-limit.server";
import type { ArquivoDoTitular } from "@/lib/lgpd/arquivo-do-titular";

export type ResultadoExportacao =
  | { resultado: "ok"; arquivo: ArquivoDoTitular }
  | { resultado: "limite"; tentarEmSegundos: number };

export const FALHA_EXPORTACAO =
  "Não conseguimos gerar seu arquivo agora. Tente de novo em instantes.";

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Lê a resposta da função do banco; formato inesperado lança (nada sai pela metade). */
export function lerResposta(resposta: unknown): ResultadoExportacao {
  if (!ehObjeto(resposta)) throw new Error(FALHA_EXPORTACAO);
  if (resposta.situacao === "limite") {
    const s = Number(resposta.tentar_em_segundos);
    return {
      resultado: "limite",
      tentarEmSegundos: Number.isFinite(s) && s > 0 ? Math.ceil(s) : 3600,
    };
  }
  if (
    resposta.situacao === "ok" &&
    ehObjeto(resposta.arquivo) &&
    ehObjeto(resposta.arquivo.sobre)
  ) {
    const arquivo = resposta.arquivo as ArquivoDoTitular;
    const sobre = resposta.arquivo.sobre as ArquivoDoTitular;
    // contato do Brizu: uma fonte só (marca.ts), para quem precisar pedir algo
    return {
      resultado: "ok",
      arquivo: { ...arquivo, sobre: { ...sobre, contato_brizu: MARCA.emailContato } },
    };
  }
  throw new Error(FALHA_EXPORTACAO);
}

export const baixarMeusDados = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ResultadoExportacao> => {
    const { userId } = context;
    let ip: string | undefined;
    let navegador: string | undefined;
    try {
      const req = getRequest();
      const v = getClientIp(req);
      ip = v === "unknown" ? undefined : v;
      navegador = req.headers.get("user-agent") ?? undefined;
    } catch {
      /* sem cabeçalhos: o registro sai sem IP e navegador */
    }

    const { data, error } = await supabaseAdmin.rpc("exportar_dados_do_titular", {
      _user_id: userId,
      ...(ip ? { _ip: ip } : {}),
      ...(navegador ? { _user_agent: navegador } : {}),
    });
    if (error) {
      // só o código do banco: a mensagem pode ecoar valores (achado do DeepSeek)
      logger.error("[lgpd-exportacao] a função do banco falhou", { codigo: error.code });
      throw new Error(FALHA_EXPORTACAO);
    }
    try {
      return lerResposta(data);
    } catch (e) {
      logger.error("[lgpd-exportacao] resposta fora do formato");
      throw e;
    }
  });
