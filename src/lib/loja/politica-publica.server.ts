/**
 * Leitura PÚBLICA da política de cancelamento (service role). As fontes vêm por
 * parâmetro para o teste exercitar cada ramo sem banco; `fontesReais` liga ao
 * banco de verdade.
 *
 * Regras:
 *  - o limite por IP vem ANTES de qualquer leitura (estourou = lança, sem tocar no banco);
 *  - o estabelecimento é achado pelo slug em marketplace_shops (visível, plano
 *    ativo e pronto para agendar): não publicado, suspenso, com agendamento
 *    desligado ou que nem existe dão a MESMA resposta vazia;
 *  - política desligada ou ausente e sem sinal dão essa mesma resposta vazia;
 *  - o corpo só leva os quatro números e se há sinal; nada mais sai.
 * Erro de leitura lança: a tela diz que não deu para ver, nunca inventa política.
 */
import { logger } from "@/lib/infra/logger";
import {
  COLUNAS_DA_POLITICA,
  RESPOSTA_VAZIA,
  politicaDaLinha,
  type LinhaDaPolitica,
  type RespostaDaPolitica,
} from "@/lib/loja/politica-publica";

export type FontesDaPolitica = {
  /** false = limite por IP estourado */
  limitar: () => Promise<boolean>;
  /** id do estabelecimento publicado e pronto para agendar com este slug; null = nenhum */
  lojaPublicaPorSlug: (slug: string) => Promise<string | null>;
  linhaDaPolitica: (lojaId: string) => Promise<LinhaDaPolitica | null>;
  pedeSinal: (lojaId: string) => Promise<boolean>;
};

export async function lerPoliticaPublica(
  slug: string,
  fontes: FontesDaPolitica,
): Promise<RespostaDaPolitica> {
  if (!(await fontes.limitar())) throw new Error("rate_limit_exceeded");
  const lojaId = await fontes.lojaPublicaPorSlug(slug);
  if (!lojaId) return { ...RESPOSTA_VAZIA };
  const [linha, pedeSinal] = await Promise.all([
    fontes.linhaDaPolitica(lojaId),
    fontes.pedeSinal(lojaId),
  ]);
  return { politica: politicaDaLinha(linha), pedeSinal };
}

/** Fontes ligadas ao banco (service role) e ao limite por IP da requisição. */
export async function fontesReais(): Promise<FontesDaPolitica> {
  const { getRequest } = await import("@tanstack/react-start/server");
  const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const ip = getClientIp(getRequest());
  return {
    limitar: async () => (await checkRateLimit(`politica-publica:${ip}`, 120, 300)).allowed,
    lojaPublicaPorSlug: async (slug) => {
      const { data, error } = await supabaseAdmin
        .from("marketplace_shops")
        .select("id")
        .eq("slug", slug)
        .limit(2);
      if (error) throw new Error("politica_publica_loja_falhou");
      // zero ou mais de um com o mesmo slug: nenhum
      return data && data.length === 1 && data[0]?.id ? String(data[0].id) : null;
    },
    linhaDaPolitica: async (lojaId) => {
      const { data, error } = await supabaseAdmin
        .from("barber_cancellation_policies")
        .select(COLUNAS_DA_POLITICA)
        .eq("shop_id", lojaId)
        .maybeSingle();
      if (error) throw new Error("politica_publica_leitura_falhou");
      return (data as LinhaDaPolitica | null) ?? null;
    },
    pedeSinal: async (lojaId) => {
      // a frase do sinal é complemento: falha aqui NUNCA derruba a política (sem a frase, só falta a nota)
      try {
        return await lerSeHaSinal(lojaId);
      } catch (e) {
        logger.warn("[politica-publica] sinal não lido; a política segue sem a frase do sinal", e);
        return false;
      }
    },
  };
}

/** O estabelecimento pede sinal: conta de recebimento ativa, com meio ligado e valor, e a venda online não parou pelos termos. */
export async function lerSeHaSinal(lojaId: string): Promise<boolean> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("tenant_payment_accounts")
    .select("stripe_status, card_enabled, pix_enabled, policy_type, deposit_value")
    .eq("shop_id", lojaId)
    .maybeSingle();
  if (error) throw new Error("politica_publica_sinal_falhou");
  if (!data) return false;
  const meio = data.card_enabled === true || data.pix_enabled === true;
  const pede =
    data.stripe_status === "ACTIVE" &&
    meio &&
    data.policy_type === "DEPOSIT" &&
    Number(data.deposit_value) > 0;
  if (!pede) return false;
  const { vendaOnlineLiberada } = await import("@/lib/financeiro/venda-online-liberada.server");
  return vendaOnlineLiberada(lojaId);
}
