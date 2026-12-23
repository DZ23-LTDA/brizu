/**
 * "Tem horário" na página da busca (R57 F3), do lado do navegador, sem React: a chave do cache,
 * os textos, a ordem e a FONTE da consulta. A interface só conversa com este módulo; quando a R58
 * acelerar o filtro por dia (por exemplo trazendo o primeiro horário já na busca), basta trocar
 * `fonteDoServidor` por outra função do mesmo tipo, sem mexer nos componentes.
 *
 * Honestidade: o "primeiro" é o primeiro horário livre NO MOMENTO da consulta. Ele pode ser
 * tomado antes de a pessoa chegar ao agendamento (o motor confere de novo ao abrir). Por isso o
 * cache vale pouco (TTL curto) e nada aqui fala em "tempo real".
 */
import { FUSO_PLATAFORMA, dataValida, hojeNaLoja, rotuloDia, somarDias } from "@/lib/shop-clock";
import { MAX_LOJAS_POR_PEDIDO, normalizarServico } from "@/lib/loja/tem-horario";
import { DIAS_NA_ETAPA_DE_DATA } from "@/lib/link-de-agendamento";

export type PedidoTemHorario = { shopIds: string[]; servico: string; dia: string };
export type RespostaDeLoja = {
  tem: boolean;
  primeiro: string | null;
  /**
   * O servidor não conseguiu conferir esta loja (sem vaga no motor, leitura com defeito): a
   * resposta NÃO vale como "sem horário". Hoje o F2 ainda não manda este campo (responde
   * `tem: false`); a interface já o trata como "Não deu para conferir agora" e não o guarda.
   */
  incerto?: boolean;
};

/** O que a interface precisa de uma loja: nunca "sem horário" por falha da consulta. */
export type EstadoDaLoja =
  | { fase: "carregando" }
  | { fase: "pronto"; tem: boolean; primeiro: string | null }
  | { fase: "falha" };

/** A fonte da consulta: por loja, só { tem, primeiro }. Trocável (R58) sem mexer na interface. */
export type FonteDoTemHorario = (pedido: PedidoTemHorario) => Promise<Map<string, RespostaDeLoja>>;

/** Quanto tempo uma resposta vale no navegador: o horário pode ser tomado a qualquer momento. */
export const VALIDADE_DO_CACHE_MS = 60_000;

/** O id sempre em minúsculas: o servidor devolve assim, a página pode trazer de outro jeito. */
export const idDaLoja = (shopId: string): string => shopId.toLowerCase();

/** A chave do cache e da consulta: loja + serviço (normalizado como no servidor) + dia. */
export function chaveDoTemHorario(shopId: string, servico: string, dia: string): string {
  return `${idDaLoja(shopId)}|${normalizarServico(servico)}|${dia}`;
}

/** O serviço aplicado vale para consultar (≥ 2 letras, como no servidor)? */
export function servicoConsultavel(servico: string): boolean {
  return normalizarServico(servico) !== "";
}

export const hojeDaPlataforma = (agora: Date = new Date()): string =>
  hojeNaLoja(agora, FUSO_PLATAFORMA);

export const amanhaDaPlataforma = (agora: Date = new Date()): string =>
  somarDias(hojeDaPlataforma(agora), 1);

/**
 * O último dia que a busca oferece: o mesmo da etapa de data do /agendar (a mesma constante), para
 * a etiqueta "Próximo horário" sempre poder levar o dia ao agendamento. Se o /agendar passar a
 * oferecer mais dias, a busca acompanha sozinha.
 */
export const ultimoDiaDaBusca = (hoje: string): string =>
  somarDias(hoje, DIAS_NA_ETAPA_DE_DATA - 1);

/** O dia da URL serve para a busca (data real, de hoje até o último dia da etapa de data)? Senão, "". */
export function diaDaBuscaOuVazio(valor: unknown, agora: Date = new Date()): string {
  if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor) || !dataValida(valor)) {
    return "";
  }
  const hoje = hojeDaPlataforma(agora);
  return valor >= hoje && valor <= ultimoDiaDaBusca(hoje) ? valor : "";
}

/** "hoje", "amanhã" ou "qua., 14" (dia curto): o jeito de falar do dia na etiqueta. */
export function nomeDoDia(dia: string, agora: Date = new Date()): string {
  if (dia === hojeDaPlataforma(agora)) return "hoje";
  if (dia === amanhaDaPlataforma(agora)) return "amanhã";
  return rotuloDia(dia, { weekday: "short", day: "2-digit", month: "2-digit" });
}

/** O texto do cartão. `primeiro` é "15:30". */
export function textoDaEtiqueta(dia: string, primeiro: string, agora: Date = new Date()): string {
  return `Próximo horário: ${nomeDoDia(dia, agora)} ${primeiro}`;
}

/** "Sem horário hoje", "Sem horário amanhã", "Sem horário neste dia". */
export function textoSemHorario(dia: string, agora: Date = new Date()): string {
  const nome = nomeDoDia(dia, agora);
  return nome === "hoje" || nome === "amanhã" ? `Sem horário ${nome}` : "Sem horário neste dia";
}

/** `seq` = a ordem de EMISSÃO do pedido (contador): vale mais que o relógio, que pode empatar. */
type Cache = Map<string, { em: number; seq: number; resposta: RespostaDeLoja }>;

let emissoes = 0;

export function criarCacheDoTemHorario(): Cache {
  return new Map();
}

/** Lojas da página que ainda precisam ser consultadas (fora do cache válido). */
export function lojasSemCache(
  cache: Cache,
  shopIds: string[],
  servico: string,
  dia: string,
  agora: number,
): string[] {
  return shopIds.filter((id) => {
    const guardada = cache.get(chaveDoTemHorario(id, servico, dia));
    return !guardada || agora - guardada.em > VALIDADE_DO_CACHE_MS;
  });
}

/**
 * Consulta UMA vez por página (e por troca de dia): só as lojas fora do cache, até o teto do
 * servidor; devolve o estado de todas. Uma falha vira "falha" para as lojas que dependiam dela,
 * nunca "sem horário". Só uma resposta DENTRO da validade vale: se a renovação de uma resposta
 * vencida falha (rede, limite, resposta incompleta ou incerta), a loja volta como "falha", e a
 * resposta velha nunca reaparece como se fosse atual.
 */
export async function consultarPagina(
  fonte: FonteDoTemHorario,
  cache: Cache,
  pedido: PedidoTemHorario,
  agora: () => number = Date.now,
): Promise<Map<string, EstadoDaLoja>> {
  const todos = [...new Set(pedido.shopIds.map(idDaLoja))];
  // o cache vale ANTES do corte: acima do teto do servidor (o pedido inteiro seria recusado) manda
  // só as primeiras que faltam; as outras voltam como "falha" (não consultadas) e a nova tentativa
  // avança para elas, nunca esqueleto eterno nem as mesmas 24 de novo
  const faltam = lojasSemCache(cache, todos, pedido.servico, pedido.dia, agora()).slice(
    0,
    MAX_LOJAS_POR_PEDIDO,
  );
  const estados = new Map<string, EstadoDaLoja>();
  if (faltam.length) {
    // o instante em que o pedido SAIU: duas consultas da mesma chave podem voltar fora de ordem, e
    // a mais velha não pode sobrescrever a mais nova no cache (nem esticar a validade dela)
    const emissao = agora();
    const ordem = ++emissoes;
    try {
      const resposta = await fonte({ shopIds: faltam, servico: pedido.servico, dia: pedido.dia });
      for (const id of faltam) {
        const r = resposta.get(id);
        // a loja que não voltou na resposta NÃO é "sem horário": é uma resposta incompleta
        if (r && !r.incerto) {
          const chave = chaveDoTemHorario(id, pedido.servico, pedido.dia);
          const atual = cache.get(chave);
          if (!atual || atual.seq <= ordem) {
            cache.set(chave, { em: emissao, seq: ordem, resposta: r });
          }
        }
      }
    } catch {
      // a consulta falhou (rede, limite, servidor): as lojas sem cache ficam "falha" abaixo
    }
  }
  const agoraFinal = agora();
  for (const id of todos) {
    const guardada = cache.get(chaveDoTemHorario(id, pedido.servico, pedido.dia));
    const valida = !!guardada && agoraFinal - guardada.em <= VALIDADE_DO_CACHE_MS;
    estados.set(
      id,
      guardada && valida
        ? { fase: "pronto", tem: guardada.resposta.tem, primeiro: guardada.resposta.primeiro }
        : { fase: "falha" },
    );
  }
  return estados;
}

/**
 * Reordena SÓ a página que veio: quem tem horário primeiro, o resto na ordem original (a
 * distância no "perto de mim", a relevância fora dele). Estável. Só reordena quando TODAS as
 * lojas consultadas têm resposta de verdade (nada de reordenar no meio do carregamento nem com
 * falha: a lista não pula, e falha nunca vira posição).
 */
export function ordenarPelaPagina<T>(
  itens: T[],
  idDe: (item: T) => string | null,
  estados: Map<string, EstadoDaLoja>,
): T[] {
  const consultados = itens.map((i) => idDe(i)).filter((id): id is string => !!id);
  if (!consultados.length) return itens;
  const todosProntos = consultados.every((id) => estados.get(idDaLoja(id))?.fase === "pronto");
  if (!todosProntos) return itens;
  const tem = (item: T) => {
    const id = idDe(item);
    const e = id ? estados.get(idDaLoja(id)) : undefined;
    return e?.fase === "pronto" && e.tem ? 0 : 1;
  };
  return itens
    .map((item, indice) => ({ item, indice }))
    .sort((a, b) => tem(a.item) - tem(b.item) || a.indice - b.indice)
    .map((x) => x.item);
}

/** A fonte real: a função de servidor da F2 (importada só quando a página consulta). */
// uma importação só, compartilhada: consultas juntas (outra página, outro dia) não competem por ela
let funcaoDoServidor: Promise<typeof import("@/lib/loja/tem-horario.functions")> | null = null;
const carregarFuncaoDoServidor = () =>
  (funcaoDoServidor ??= import("@/lib/loja/tem-horario.functions").catch((erro: unknown) => {
    funcaoDoServidor = null; // falhou ao carregar: a próxima consulta tenta de novo
    throw erro;
  }));

export const fonteDoServidor: FonteDoTemHorario = async (pedido) => {
  const { consultarTemHorario } = await carregarFuncaoDoServidor();
  const { lojas } = await consultarTemHorario({ data: pedido });
  return new Map(
    lojas.map((l) => [
      idDaLoja(l.shopId),
      { tem: l.tem, primeiro: l.primeiro, incerto: (l as { incerto?: boolean }).incerto },
    ]),
  );
};
