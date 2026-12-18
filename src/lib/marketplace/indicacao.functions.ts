import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createServerFn } from "@tanstack/react-start";
import { logger } from "@/lib/infra/logger";
import { prettyFromSlug } from "@/lib/marketplace/verticals";
import {
  esquemaDaIndicacao,
  normalizarContato,
  type EntradaDaIndicacao,
  type RespostaDaIndicacao,
} from "@/lib/marketplace/indicacao";

/**
 * G4 (parte 2): grava uma indicação de salão. Público (sem conta). O limite de
 * envios vem antes de tudo e conta por uma chave cifrada (chaveDoLimite), nunca
 * pelo IP em claro; o IP não vai a tabela nenhuma. A função
 * do banco brizu_indicar_salao (migração 20261124002190) é a fronteira: recusa
 * contato sem consentimento, UF fora das 27 e cidade com 3 lojas ativas ou
 * mais, não duplica a mesma indicação e aplica a retenção. O nome da cidade
 * gravado sai do slug, aqui no servidor: o que o navegador manda é ignorado.
 */
/**
 * Chave do limite de envios SEM o IP: HMAC-SHA256 do IP com um segredo do
 * servidor e o dia (UTC). A tabela de baldes do limite guarda só isto; sem o
 * segredo não há como voltar ao IP, e a chave muda todo dia.
 */
export async function chaveDoLimite(ip: string, agora: Date, segredo: string): Promise<string> {
  const { createHmac } = await import("node:crypto");
  const dia = agora.toISOString().slice(0, 10);
  const digest = createHmac("sha256", segredo).update(`${dia}|${ip}`).digest("hex");
  return `indicacao-salao:${digest.slice(0, 32)}`;
}

export const indicarSalao = createServerFn({ method: "POST" })
  .validator((d: EntradaDaIndicacao) => esquemaDaIndicacao.parse(d))
  .handler(async ({ data }): Promise<RespostaDaIndicacao> => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    const segredo = lerAmbiente("OTP_HMAC_SECRET") || lerAmbiente("CRON_SECRET");
    if (!segredo) {
      // sem segredo não há como cifrar o IP: não grava a chave (falha fechada)
      logger.error("[indicacao-salao] sem OTP_HMAC_SECRET/CRON_SECRET para o limite");
      return { ok: false, motivo: "falha" };
    }
    const chave = await chaveDoLimite(getClientIp(getRequest()), new Date(), segredo);
    const rl = await checkRateLimit(chave, 5, 3600);
    if (!rl.allowed) return { ok: false, motivo: "limite" };

    const contato = normalizarContato(data.contato);
    if (!contato.ok) return { ok: false, motivo: "contato_invalido" };
    if (contato.contato && !data.consentimento) return { ok: false, motivo: "sem_consentimento" };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.rpc("brizu_indicar_salao", {
      _nome_do_salao: data.nomeDoSalao,
      _cidade_slug: data.cidadeSlug,
      _cidade_nome: prettyFromSlug(data.cidadeSlug),
      _uf: data.uf,
      _contato: contato.contato,
      _consentimento: contato.contato ? data.consentimento : false,
    });
    if (error) {
      const msg = error.message ?? "";
      if (msg.includes("cidade_atendida")) return { ok: false, motivo: "cidade_atendida" };
      if (msg.includes("limite_global")) return { ok: false, motivo: "limite" };
      if (msg.includes("uf_invalida")) return { ok: false, motivo: "falha" };
      logger.error("[indicacao-salao] não gravou", { code: error.code });
      return { ok: false, motivo: "falha" };
    }
    return { ok: true };
  });
