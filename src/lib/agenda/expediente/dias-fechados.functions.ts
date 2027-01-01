/**
 * Dias da semana em que a loja não abre, para a etapa de data do agendamento
 * público desabilitar esses dias (antes o cliente clicava e via "Sem horários
 * livres").
 *
 * Lê a MESMA fonte da disponibilidade (tabela `business_hours`, src/lib/
 * availability.server.ts), não o JSON `shops.business_hours`, para nunca
 * bloquear um dia que a agenda considera aberto. Loja inexistente ou sem
 * expediente cadastrado: lista vazia CONFIRMADA (nada a bloquear). Erro de
 * leitura, tempo esgotado ou limite atingido: resultado INCERTO, devolvido
 * como dado pelo server fn; a rota mostra o aviso de dias não confirmados, em
 * vez de afirmar que todos os dias abrem. A etapa de horário continua sendo a
 * palavra final. A consulta ao banco fica em dias-fechados-consulta.server.ts
 * (só o servidor carrega, de dentro do handler).
 */
import { diaTemExpediente } from "@/lib/agenda/expediente/business-hours";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { logger } from "@/lib/infra/logger";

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
export const CACHE_MS = 60 * 1000;
/** Loja inexistente (resposta válida): guarda o "nada a bloquear" por pouco
 * tempo, para slugs aleatórios não virarem uma consulta ao banco cada um.
 * Falha de leitura, cancelamento e tempo esgotado NÃO são guardados. */
export const CACHE_NEGATIVO_MS = 30 * 1000;
const CACHE_MAX = 500;
const cache = new Map<string, { ate: number; dias: number[]; abertas?: string[] }>();
/** Pedidos simultâneos para a mesma loja esperam a mesma consulta. */
const emAndamento = new Map<string, Promise<EstadoDiasFechados>>();
/** Geração da consulta vigente por loja: só ela pode gravar no cache. Uma
 * consulta que perdeu o tempo (ou foi substituída) nunca sobrescreve outra. */
const geracoes = new Map<string, number>();
let ultimaGeracao = 0;
const EM_ANDAMENTO_MAX = 200;
/** Consultas realmente em execução (inclui as já canceladas que ainda não
 * terminaram). No teto, nem começa outra: devolve "nada a bloquear". */
const pendentes = new Set<symbol>();
const PENDENTES_MAX = 50;
const CONSULTA_MAX_MS = 5_000;
/** Depois do cancelamento, quanto tempo uma consulta que IGNORA o abort ainda
 * ocupa vaga. Passado isso a vaga é liberada (uma vez só), para o teto não
 * travar para sempre se o cliente do banco ficar preso. */
const VAGA_APOS_ABORT_MS = 30_000;
/** Consultas que ainda não terminaram DE FATO (inclusive as que perderam a
 * vaga pelo prazo). Teto rígido: acima dele nem começa outra. Uma consulta
 * presa para sempre deixa de contar VIVA_APOS_ABORT_MS depois do abort (com
 * log de erro), para o recurso não ficar desligado até reiniciar o processo. */
let vivas = 0;
const VIVAS_MAX = 200;
const VIVA_APOS_ABORT_MS = 120_000;

/** `abertas` só existe quando há alguma data: resposta sem ela é a de sempre. */
const comAbertas = (dias: number[], abertas: string[] | undefined) =>
  abertas?.length ? { dias, abertas } : { dias };

function guardar(slug: string, dias: number[], validadeMs: number, abertas?: string[]): void {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(slug, { ate: Date.now() + validadeMs, ...comAbertas(dias, abertas) });
}

/** Só para testes. */
export function _limparCacheDiasFechados(): void {
  cache.clear();
  emAndamento.clear();
  geracoes.clear();
  pendentes.clear();
  vivas = 0;
}

/** Resultado de uma consulta: dias e por quanto tempo valem; null = não guardar
 * (limite por IP estourado, falha de leitura ou consulta cancelada). */
export type ResultadoConsulta = { dias: number[]; abertas?: string[]; validadeMs: number } | null;
export type ConsultaDiasFechados = (slug: string, sinal: AbortSignal) => Promise<ResultadoConsulta>;

/** `incerto`: não foi possível confirmar (erro, tempo, limite); `dias` vem vazio. */
type EstadoDiasFechados = { dias: number[]; abertas?: string[]; incerto: boolean };
const incerto = (): EstadoDiasFechados => ({ dias: [], incerto: true });

/**
 * Cache, deduplicação e tempo limite em volta da consulta. Ao estourar o tempo,
 * a consulta é CANCELADA (AbortSignal chega ao Supabase) e o resultado é
 * INCERTO; só respostas confirmadas vão para o cache.
 */
export async function resolverDiasFechadosComEstado(
  slug: string,
  consultar: ConsultaDiasFechados,
  maxMs: number = CONSULTA_MAX_MS,
): Promise<EstadoDiasFechados> {
  const noCache = cache.get(slug);
  if (noCache && Date.now() < noCache.ate) {
    return { ...comAbertas(noCache.dias, noCache.abertas), incerto: false };
  }
  const andamento = emAndamento.get(slug);
  if (andamento) return andamento;

  if (pendentes.size >= PENDENTES_MAX || vivas >= VIVAS_MAX) {
    logger.warn("[dias-fechados] muitas consultas pendentes; sem dica de dias fechados", { slug });
    return incerto();
  }
  const geracao = ++ultimaGeracao;
  geracoes.set(slug, geracao);
  const vigente = () => geracoes.get(slug) === geracao;
  const controle = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let prazoVaga: ReturnType<typeof setTimeout> | undefined;
  let prazoViva: ReturnType<typeof setTimeout> | undefined;

  // Vaga liberada exatamente uma vez: quando a consulta termina OU, se ela
  // ignorar o cancelamento, VAGA_APOS_ABORT_MS depois do abort.
  const vaga = Symbol(slug);
  pendentes.add(vaga);
  const liberarVaga = () => {
    clearTimeout(prazoVaga);
    pendentes.delete(vaga);
  };
  // Mesma ideia para o teto de vivas: desconta uma vez só, no término ou no prazo.
  let contaViva = true;
  const liberarViva = () => {
    clearTimeout(prazoViva);
    if (!contaViva) return;
    contaViva = false;
    vivas = Math.max(0, vivas - 1);
  };
  vivas++;
  const execucao = consultar(slug, controle.signal)
    .finally(() => {
      liberarViva();
      liberarVaga();
    })
    .then(
      (r): EstadoDiasFechados => {
        // null: limite por IP, falha de leitura ou cancelada. Incerto, não guarda.
        if (!r) return incerto();
        if (vigente()) guardar(slug, r.dias, r.validadeMs, r.abertas);
        return { ...comAbertas(r.dias, r.abertas), incerto: false };
      },
      // Falha (banco, rede, import): INCERTO e NÃO guarda: não dá para afirmar
      // que os dias estão abertos. A carga continua contida pela deduplicação,
      // pelo teto de pendentes e pelo limite por IP.
      (): EstadoDiasFechados => incerto(),
    );
  const limite = new Promise<EstadoDiasFechados>((resolve) => {
    timer = setTimeout(() => {
      logger.warn("[dias-fechados] consulta passou do tempo; cancelada", { slug });
      controle.abort();
      prazoVaga = setTimeout(() => {
        logger.warn("[dias-fechados] consulta ignorou o cancelamento; vaga liberada pelo prazo", {
          slug,
        });
        liberarVaga();
      }, VAGA_APOS_ABORT_MS);
      prazoViva = setTimeout(() => {
        logger.error(
          "[dias-fechados] consulta presa depois do cancelamento; deixa de contar no teto",
          {
            slug,
          },
        );
        liberarViva();
      }, VIVA_APOS_ABORT_MS);
      resolve(incerto());
    }, maxMs);
  });

  const consulta: Promise<EstadoDiasFechados> = Promise.race([execucao, limite]).finally(() => {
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

// Nome novo de propósito (antes buscarDiasFechados, que devolvia number[]): uma
// aba com o bundle antigo chama o id antigo, recebe erro e o loader antigo cai
// na lista vazia, em vez de receber um objeto onde esperava uma lista.
export const buscarEstadoDiasFechados = createServerFn({ method: "GET" })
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
  // O estado incerto viaja como DADO (não como exceção): o loader marca
  // diasFechadosIncertos e a tela avisa, em vez de tratar como "nenhum dia fechado".
  .handler(async ({ data }): Promise<EstadoDiasFechados> => {
    // import dinâmico DENTRO do handler: o código de servidor (service role,
    // getRequest) nunca entra no bundle do cliente
    const { consultarDiasFechados } =
      await import("@/lib/agenda/expediente/dias-fechados-consulta.server");
    return resolverDiasFechadosComEstado(data.slug, consultarDiasFechados);
  });
