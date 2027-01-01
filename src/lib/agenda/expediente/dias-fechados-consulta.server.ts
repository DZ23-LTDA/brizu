/**
 * Consulta dos dias fechados no banco (service role, limite por IP). Só o
 * servidor carrega este módulo: o handler de buscarEstadoDiasFechados o importa de
 * forma dinâmica. null = não confirmado (limite, erro de leitura, cancelada),
 * que vira estado INCERTO em resolverDiasFechadosComEstado.
 */
import { MOTOR_DE_AGENDA } from "@/lib/marketplace/verticals";
import { logger } from "@/lib/infra/logger";
import {
  CACHE_MS,
  CACHE_NEGATIVO_MS,
  diasFechadosDoExpediente,
  type LinhaExpediente,
  type ResultadoConsulta,
} from "@/lib/agenda/expediente/dias-fechados.functions";
export async function consultarDiasFechados(
  slug: string,
  sinal: AbortSignal,
): Promise<ResultadoConsulta> {
  // Fora do cache: limite por IP antes de tocar o banco com service role.
  // Estourou: não consulta, não bloqueia nada e NÃO grava cache (não deixa
  // um abusador "envenenar" a resposta de todos).
  const { getRequest } = await import("@tanstack/react-start/server");
  const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
  // O limite só conta quando o cache por loja não tem a resposta: uma rede
  // inteira atrás do mesmo IP divide o cache. Esgota só quem varre muitas
  // lojas diferentes em pouco tempo (robô).
  const limite = await checkRateLimit(
    `dias-fechados:${getClientIp(getRequest())}`,
    120,
    300,
    sinal,
  );
  // Cancelada pelo tempo limite: não começa nenhuma consulta depois disso.
  if (sinal.aborted) return null;
  if (!limite.allowed) {
    logger.warn("[dias-fechados] limite por IP atingido; sem dica de dias fechados", { slug });
    return null;
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  if (sinal.aborted) return null;
  // Mesmo filtro da rota de agendamento: o "motor" de todo o Brizu é
  // business_type 'barbearia' (o ramo real fica em shops.ramos). Evita
  // ambiguidade se o mesmo slug existir em outra vertical.
  const { data: loja, error: erroLoja } = await supabaseAdmin
    .from("shops")
    .select("id")
    .eq("slug", slug)
    .eq("business_type", MOTOR_DE_AGENDA)
    .abortSignal(sinal)
    .maybeSingle();
  if (erroLoja) {
    logger.warn("[dias-fechados] falha ao ler a loja; sem dica de dias fechados", { slug });
    return null;
  }
  if (sinal.aborted) return null;
  if (!loja) {
    // Slug inexistente ou de outra vertical: normal (link errado), sem alarme.
    logger.info("[dias-fechados] loja não encontrada; sem dica de dias fechados", { slug });
    return { dias: [], validadeMs: CACHE_NEGATIVO_MS };
  }
  const { data: linhas, error } = await supabaseAdmin
    .from("business_hours")
    .select("weekday, closed, opens_at, closes_at")
    .eq("shop_id", (loja as { id: string }).id)
    .abortSignal(sinal);
  if (error || !linhas) {
    logger.warn("[dias-fechados] falha ao ler o expediente; sem dica de dias fechados", {
      slug,
      codigo: error?.code ?? null,
    });
    return null;
  }
  const dias = diasFechadosDoExpediente(linhas as LinhaExpediente[]);
  if (!dias.length) return { dias, validadeMs: CACHE_MS };
  // data com horário especial abre um dia fechado na semana; desde ontem (UTC) cobre qualquer fuso
  const { data: especiais, error: erroEspeciais } = await supabaseAdmin
    .from("brizu_horarios_especiais")
    .select("dia")
    .eq("shop_id", (loja as { id: string }).id)
    .gte("dia", new Date(Date.now() - 24 * 60 * 60_000).toISOString().slice(0, 10))
    .abortSignal(sinal);
  if (erroEspeciais || !especiais) {
    logger.warn("[dias-fechados] falha ao ler os dias especiais; sem dica de dias fechados", {
      slug,
      codigo: erroEspeciais?.code ?? null,
    });
    return null;
  }
  const abertas = (especiais as Array<{ dia: string }>).map((e) => e.dia);
  return { dias, abertas, validadeMs: CACHE_MS };
}
