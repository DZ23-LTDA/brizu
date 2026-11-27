/**
 * Dias da semana em que a loja não abre, para a etapa de data do agendamento
 * público desabilitar esses dias (antes o cliente clicava e via "Sem horários
 * livres").
 *
 * Lê a MESMA fonte da disponibilidade (tabela `business_hours`, src/lib/
 * availability.server.ts), não o JSON `shops.business_hours`, para nunca
 * bloquear um dia que a agenda considera aberto. Na dúvida (sem linhas, erro,
 * loja inexistente), devolve lista vazia: nada é bloqueado e a etapa de
 * horário continua sendo a palavra final.
 */
import { MOTOR_DE_AGENDA } from "@/lib/marketplace/verticals";
import { diaTemExpediente } from "@/lib/business-hours";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { logger } from "@/lib/logger";

export type LinhaExpediente = {
  weekday: number;
  closed: boolean;
  opens_at: string | null;
  closes_at: string | null;
};

/**
 * 0 = domingo … 6 = sábado. Mesma regra do motor de disponibilidade
 * (availability.server.ts): um dia SEM linha, marcado `closed` ou sem horário
 * de abertura/fechamento não tem horários, logo aparece como fechado.
 * Exceções (nada é bloqueado; a etapa de horário decide): nenhuma linha
 * cadastrada, ou todos os 7 dias fechados (configuração incompleta).
 */
export function diasFechadosDoExpediente(linhas: readonly LinhaExpediente[]): number[] {
  const validas = linhas.filter((l) => l.weekday >= 0 && l.weekday <= 6);
  if (!validas.length) return [];
  const fechados: number[] = [];
  for (let dia = 0; dia <= 6; dia++) {
    const l = validas.find((x) => x.weekday === dia);
    if (!diaTemExpediente(l)) fechados.push(dia);
  }
  return fechados.length >= 7 ? [] : fechados;
}

/**
 * Cache curto por loja (60 s): segura picos na rota pública sem deixar a tela
 * muito tempo desatualizada quando a dona muda o expediente. É só a dica
 * visual; a etapa de horário (availability.server.ts) consulta o banco a cada
 * pedido e continua sendo a palavra final.
 */
const CACHE_MS = 60 * 1000;
/** Loja inexistente (resposta válida): guarda o "nada a bloquear" por pouco
 * tempo, para slugs aleatórios não virarem uma consulta ao banco cada um.
 * Falha de leitura, cancelamento e tempo esgotado NÃO são guardados. */
const CACHE_NEGATIVO_MS = 30 * 1000;
const CACHE_MAX = 500;
const cache = new Map<string, { ate: number; dias: number[] }>();
/** Pedidos simultâneos para a mesma loja esperam a mesma consulta. */
const emAndamento = new Map<string, Promise<number[]>>();
/** Geração da consulta vigente por loja: só ela pode gravar no cache. Uma
 * consulta que perdeu o tempo (ou foi substituída) nunca sobrescreve outra. */
const geracoes = new Map<string, number>();
let ultimaGeracao = 0;
const EM_ANDAMENTO_MAX = 200;
/** Consultas realmente em execução (inclui as já canceladas que ainda não
 * terminaram). No teto, nem começa outra: devolve "nada a bloquear". */
let pendentes = 0;
const PENDENTES_MAX = 50;
const CONSULTA_MAX_MS = 5_000;

function guardar(slug: string, dias: number[], validadeMs: number): number[] {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(slug, { ate: Date.now() + validadeMs, dias });
  return dias;
}

/** Só para testes. */
export function _limparCacheDiasFechados(): void {
  cache.clear();
  emAndamento.clear();
  geracoes.clear();
  pendentes = 0;
}

/** Resultado de uma consulta: dias e por quanto tempo valem; null = não guardar
 * (limite por IP estourado, falha de leitura ou consulta cancelada). */
export type ResultadoConsulta = { dias: number[]; validadeMs: number } | null;
export type ConsultaDiasFechados = (slug: string, sinal: AbortSignal) => Promise<ResultadoConsulta>;

/**
 * Cache, deduplicação e tempo limite em volta da consulta. Ao estourar o tempo,
 * a consulta é CANCELADA (AbortSignal chega ao Supabase) e devolve "nada a
 * bloquear"; a etapa de horário continua sendo a palavra final.
 */
export async function resolverDiasFechados(
  slug: string,
  consultar: ConsultaDiasFechados,
  maxMs: number = CONSULTA_MAX_MS,
): Promise<number[]> {
  const noCache = cache.get(slug);
  if (noCache && Date.now() < noCache.ate) return noCache.dias;
  const andamento = emAndamento.get(slug);
  if (andamento) return andamento;

  if (pendentes >= PENDENTES_MAX) {
    logger.warn("[dias-fechados] muitas consultas pendentes; sem dica de dias fechados", { slug });
    return [];
  }
  const geracao = ++ultimaGeracao;
  geracoes.set(slug, geracao);
  const vigente = () => geracoes.get(slug) === geracao;
  const controle = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  pendentes++;
  const execucao = consultar(slug, controle.signal)
    .finally(() => {
      pendentes--;
    })
    .then(
      (r) => {
        if (r && vigente()) guardar(slug, r.dias, r.validadeMs);
        return r?.dias ?? [];
      },
      // Falha (banco, rede, import): responde "nada a bloquear" a ESTE pedido,
      // mas NÃO guarda: não dá para afirmar que os dias estão abertos. A carga
      // continua contida pela deduplicação, pelo teto de pendentes e pelo
      // limite por IP.
      () => [] as number[],
    );
  const limite = new Promise<number[]>((resolve) => {
    timer = setTimeout(() => {
      logger.warn("[dias-fechados] consulta passou do tempo; cancelada", { slug });
      controle.abort();
      resolve([]);
    }, maxMs);
  });

  const consulta: Promise<number[]> = Promise.race([execucao, limite]).finally(() => {
    clearTimeout(timer);
    if (emAndamento.get(slug) === consulta) emAndamento.delete(slug);
    // Encerrada: tira a geração; uma resposta tardia não acha mais "vigente".
    if (vigente()) geracoes.delete(slug);
  });
  // Muitas lojas diferentes ao mesmo tempo (varredura): não guarda mais
  // promessas; cada pedido segue sozinho, ainda limitado por IP e pelo tempo.
  if (emAndamento.size < EM_ANDAMENTO_MAX) emAndamento.set(slug, consulta);
  return consulta;
}

export const buscarDiasFechados = createServerFn({ method: "GET" })
  .validator((v: unknown) =>
    z
      .object({
        slug: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .regex(/^[a-z0-9-]+$/),
      })
      .parse(v),
  )
  .handler(({ data }): Promise<number[]> => resolverDiasFechados(data.slug, consultarDiasFechados));

async function consultarDiasFechados(slug: string, sinal: AbortSignal): Promise<ResultadoConsulta> {
  // Fora do cache: limite por IP antes de tocar o banco com service role.
  // Estourou: não consulta, não bloqueia nada e NÃO grava cache (não deixa
  // um abusador "envenenar" a resposta de todos).
  const { getRequest } = await import("@tanstack/react-start/server");
  const { checkRateLimit, getClientIp } = await import("@/lib/rate-limit.server");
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
  return { dias: diasFechadosDoExpediente(linhas as LinhaExpediente[]), validadeMs: CACHE_MS };
}
