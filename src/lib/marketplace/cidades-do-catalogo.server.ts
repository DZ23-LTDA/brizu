/**
 * Leitura e cache das cidades do catálogo público (R58 F0.2a), só no servidor.
 *
 * A lista vem de `brizu_cidades_do_catalogo` (migração 20261124003150), chamada pelo cliente
 * anônimo (a mesma permissão da página pública da loja): o banco conta os perfis publicados por
 * estado e grafia e devolve tudo num valor só. Num valor, e não em linhas, porque a API corta
 * respostas em 1.000 linhas sem avisar.
 *
 * Cache por processo: a lista vale 1 hora. Vencida, quem chega recebe a lista anterior na
 * hora e uma única renovação roda por trás. Se a renovação falhar, a última lista boa
 * continua valendo até 24 horas depois de lida. Sem lista que sirva (processo que acabou de
 * subir, ou última boa com mais de 24 horas), quem chega espera a leitura por no máximo 3 s:
 * passou disso, recebe a falha "lenta" (a tela segue sem sugestões) e a leitura continua
 * por trás, para o próximo pedido. Depois de uma leitura que falha, nenhuma outra começa por
 * 30 s (banco fora do ar não recebe uma leitura por pedido). Efeito para a dona da loja:
 * cidade nova leva até 1 hora para aparecer nas sugestões (antes disso já é alcançável
 * digitando "Nome, UF").
 */
import {
  LeituraGrandeDemais,
  lerTodasAsPaginas,
  type RespostaDaPagina,
} from "@/lib/comum/leitura-paginada";
import { logger } from "@/lib/infra/logger";
import {
  agruparCidades,
  type CidadeAgrupada,
  type LinhaDeCidade,
} from "@/lib/marketplace/cidades-do-catalogo";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";

const VALIDADE_MS = 60 * 60 * 1000;
const ULTIMA_BOA_VALE_MS = 24 * 60 * 60 * 1000;
/** Quanto um pedido espera por uma leitura quando não há lista que sirva. */
export const ESPERA_MAXIMA_MS = 3000;
/** Depois de uma leitura que falha, quanto tempo sem começar outra. */
export const PAUSA_APOS_FALHA_MS = 30_000;
/** Leitura em curso há mais tempo que isto é dada como pendurada: a próxima começa outra. */
export const LEITURA_ABANDONADA_MS = 2 * 60 * 1000;
/** Teto duro da leitura em páginas (30 de 1.000): uma linha a mais e ela é recusada. */
export const MAXIMO_DE_PERFIS = 30_000;

type LojaLida = { id: unknown; state: unknown; city: unknown };
/** Os links das páginas de cidade são um complemento: a tela não espera por eles mais que isto. */
export const ESPERA_DAS_PAGINAS_MS = 500;

/** O código do erro do banco (ex.: 42501), que não tem texto de ninguém; sem ele, "sem_codigo". */
function codigoDoErro(erro: unknown): string {
  const codigo = (erro as { code?: unknown } | null)?.code;
  return typeof codigo === "string" && /^[A-Za-z0-9_]{1,20}$/.test(codigo) ? codigo : "sem_codigo";
}

/**
 * A contagem em páginas, hoje só das LOJAS por cidade: lê todas as linhas (leitura-paginada.ts:
 * por cursor, pelo tamanho real de cada página) e devolve as linhas do contrato. Lista cortada nunca
 * passa por lista completa: acima do teto a leitura falha (vale a última lista boa) e o
 * aviso registra só números. Exportada para o teste, com a página de mentira.
 */
export async function contarCidadesPorPaginas<L extends { state: unknown; city: unknown }>(
  pedirPagina: (depoisDe: L | null, tamanho: number) => PromiseLike<RespostaDaPagina<L>>,
): Promise<LinhaDeCidade[]> {
  const leitura = await lerTodasAsPaginas(pedirPagina, { maxLinhas: MAXIMO_DE_PERFIS });
  if (leitura.tipo !== "ok") {
    if (leitura.tipo === "erro" && leitura.erro instanceof LeituraGrandeDemais) {
      logger.error("[cidades-do-catalogo] teto de perfis passado; a leitura foi recusada", {
        teto: MAXIMO_DE_PERFIS,
      });
      throw new Error("catalog_cities_too_many");
    }
    throw new Error(
      `catalog_cities_failed:${leitura.tipo === "erro" ? codigoDoErro(leitura.erro) : leitura.tipo}`,
    );
  }
  const contagem = new Map<string, { uf: string; cidade: string; perfis: number }>();
  for (const { state, city } of leitura.linhas) {
    if (typeof state !== "string" || typeof city !== "string") continue;
    const uf = state.toUpperCase();
    // o texto do banco nunca tem o caractere nulo: separador que não se confunde com o nome
    const id = `${uf}\u0000${city}`;
    const linha = contagem.get(id) ?? { uf, cidade: city, perfis: 0 };
    linha.perfis++;
    contagem.set(id, linha);
  }
  return [...contagem.values()];
}

/**
 * As linhas do contrato, a partir da resposta da função. O erro leva só o código do banco; resposta
 * que não é uma lista também é falha (vale a última lista boa). Exportada para o teste.
 */
export async function lerCidadesDoCatalogo(
  chamar: () => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<LinhaDeCidade[]> {
  let resposta: { data: unknown; error: unknown };
  try {
    resposta = await chamar();
  } catch (erro) {
    throw new Error(`catalog_cities_failed:${codigoDoErro(erro)}`);
  }
  if (resposta.error) throw new Error(`catalog_cities_failed:${codigoDoErro(resposta.error)}`);
  if (!Array.isArray(resposta.data)) throw new Error("catalog_cities_failed:formato");
  return resposta.data.filter(
    (linha): linha is LinhaDeCidade => typeof linha === "object" && linha !== null,
  );
}

async function chamarFuncaoDasCidades() {
  const { supabase } = await import("@/integrations/supabase/client");
  return supabase.rpc("brizu_cidades_do_catalogo");
}

/**
 * As linhas (uf, cidade, lojas) das lojas que as páginas /buscar/<uf>/<cidade> listam: a mesma
 * fonte e o mesmo filtro delas (listMarketplaceShops). O estado só vale com duas letras exatas,
 * como no sitemap: a página compara sem cortar espaços.
 */
async function lerLojasPorCidade(): Promise<LinhaDeCidade[]> {
  const { supabase } = await import("@/integrations/supabase/client");
  const linhas = await contarCidadesPorPaginas<LojaLida>((depoisDe, tamanho) => {
    const consulta = supabase
      .from("marketplace_shops")
      .select("id,state,city")
      .in("business_type", [...CURRENT_VERTICAL.businessTypes])
      .not("slug", "is", null)
      .order("id")
      .limit(tamanho);
    return typeof depoisDe?.id === "string" ? consulta.gt("id", depoisDe.id) : consulta;
  });
  return linhas.filter(({ uf }) => typeof uf === "string" && /^[A-Z]{2}$/.test(uf));
}

/** A leitura não terminou dentro da espera (ESPERA_MAXIMA_MS por padrão); ela segue por trás. */
export class LeituraDeCidadesLenta extends Error {
  constructor() {
    super("catalog_cities_slow");
    this.name = "LeituraDeCidadesLenta";
  }
}

type Dependencias = {
  ler: () => Promise<CidadeAgrupada[]>;
  agora: () => number;
  /** recebe a causa de cada leitura que falha, uma vez por leitura (nunca texto de quem busca) */
  avisarFalha: (erro: unknown) => void;
  /** quanto quem pede espera por uma leitura (padrão ESPERA_MAXIMA_MS) */
  esperaMs?: number;
};

/** O cache descrito no topo do arquivo. Exportado para o teste, com relógio e leitura de mentira. */
export function criarCacheDeCidades({
  ler,
  agora,
  avisarFalha,
  esperaMs = ESPERA_MAXIMA_MS,
}: Dependencias) {
  let boa: { cidades: CidadeAgrupada[]; lidaEm: number; pedidaEm: number } | null = null;
  let falha: { erro: unknown; em: number } | null = null;
  let emCurso: { leitura: Promise<CidadeAgrupada[]>; desde: number } | null = null;

  function renovar(): Promise<CidadeAgrupada[]> {
    // leitura pendurada (conexão que nunca responde) não segura as seguintes para sempre
    if (emCurso && agora() - emCurso.desde >= LEITURA_ABANDONADA_MS) emCurso = null;
    if (emCurso) return emCurso.leitura;
    const desde = agora();
    const leitura: Promise<CidadeAgrupada[]> = ler()
      .then(
        (cidades) => {
          // uma leitura abandonada que termina depois da nova não põe dado mais velho no lugar
          if (!boa || desde >= boa.pedidaEm) boa = { cidades, lidaEm: agora(), pedidaEm: desde };
          falha = null;
          return cidades;
        },
        (erro: unknown) => {
          falha = { erro, em: agora() };
          // um registro por leitura, não um por pedido que esperava por ela
          avisarFalha(erro);
          throw erro;
        },
      )
      .finally(() => {
        // só a leitura vigente se retira (uma abandonada que termina depois não apaga a nova)
        if (emCurso?.leitura === leitura) emCurso = null;
      });
    emCurso = { leitura, desde };
    return leitura;
  }

  /** Espera a leitura até o prazo; estourou, quem espera recebe a falha "lenta" e ela segue. */
  function comPrazo(leitura: Promise<CidadeAgrupada[]>): Promise<CidadeAgrupada[]> {
    return new Promise((resolver, rejeitar) => {
      const relogio = setTimeout(() => rejeitar(new LeituraDeCidadesLenta()), esperaMs);
      leitura.then(
        (cidades) => {
          clearTimeout(relogio);
          resolver(cidades);
        },
        (erro) => {
          clearTimeout(relogio);
          // depois do prazo ninguém mais espera: rejeitar de novo não faz nada
          rejeitar(erro);
        },
      );
    });
  }

  return {
    async obter(): Promise<CidadeAgrupada[]> {
      const idade = boa ? agora() - boa.lidaEm : Infinity;
      if (boa && idade < VALIDADE_MS) return boa.cidades;
      const emPausa = falha !== null && agora() - falha.em < PAUSA_APOS_FALHA_MS;
      if (boa && idade < ULTIMA_BOA_VALE_MS) {
        // vencida, mas ainda serve: responde já e renova por trás (uma renovação só)
        if (!emPausa) void renovar().catch(() => undefined);
        return boa.cidades;
      }
      // nenhuma lista que sirva: em pausa, a mesma falha; senão espera a leitura, com prazo
      if (emPausa && !emCurso) throw falha!.erro;
      return comPrazo(renovar());
    },
  };
}

const cache = criarCacheDeCidades({
  ler: async () => agruparCidades(await lerCidadesDoCatalogo(chamarFuncaoDasCidades)),
  agora: Date.now,
  avisarFalha: (erro) => logger.error("[cidades-do-catalogo] a leitura das cidades falhou", erro),
});

/** As cidades com perfil publicado, já agrupadas e ordenadas (do cache deste processo). */
export function cidadesDoCatalogo(): Promise<CidadeAgrupada[]> {
  return cache.obter();
}

const cacheDasPaginas = criarCacheDeCidades({
  ler: async () => agruparCidades(await lerLojasPorCidade()),
  agora: Date.now,
  avisarFalha: (erro) =>
    logger.error("[cidades-do-catalogo] a leitura das lojas por cidade falhou", erro),
  esperaMs: ESPERA_DAS_PAGINAS_MS,
});

/** As cidades com loja no marketplace, com a contagem de LOJAS (do cache deste processo). */
export function lojasPorCidade(): Promise<CidadeAgrupada[]> {
  return cacheDasPaginas.obter();
}
