/**
 * Os dados da tela de escolha de cidade de /sou-cliente (R58 F0.2b): atalhos, estados com
 * cidade e, conforme a URL, as cidades de um estado ou as cidades com um nome.
 *
 * Tudo sai da lista de cidades em cache (cidades-do-catalogo.server.ts): nenhuma busca no
 * catálogo. Sem lista (leitura lenta ou falhando), responde `disponivel: false` com as
 * listas vazias: a tela segue, com o campo aceitando "Nome, UF". Nunca saem quantidades.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { CidadeDoCatalogo } from "@/lib/marketplace/cidades-do-catalogo";
import {
  atalhosDeCidade,
  cidadesComONome,
  cidadesDoEstado,
  ehSiglaDeEstado,
  estadosComCidade,
  paginasDeCidade,
  type PaginaDeCidade,
} from "@/lib/marketplace/escolha-de-cidade";

export type DadosDaEscolha = {
  /** há lista de cidades para mostrar (falso: leitura lenta ou falhando) */
  disponivel: boolean;
  /** as cidades com mais perfis, já na ordem, sem número */
  atalhos: CidadeDoCatalogo[];
  /** as siglas dos estados que têm cidade com perfil publicado */
  estados: string[];
  /** com estado no pedido: todas as cidades dele */
  doEstado: CidadeDoCatalogo[];
  /** com cidade no pedido (sem estado): as cidades com esse nome, uma por estado */
  comONome: CidadeDoCatalogo[];
  /** sem lugar no pedido: as cidades com página própria (vazia se a contagem ainda não chegou) */
  paginas: PaginaDeCidade[];
};

const SEM_LISTA: DadosDaEscolha = {
  disponivel: false,
  atalhos: [],
  estados: [],
  doEstado: [],
  comONome: [],
  paginas: [],
};

const entradaSchema = z.object({
  uf: z.string().trim().max(2).optional(),
  cidade: z.string().trim().max(100).optional(),
});

export const carregarEscolhaDeCidade = createServerFn({ method: "POST" })
  .validator((value: unknown) => entradaSchema.parse(value))
  .handler(async ({ data }): Promise<DadosDaEscolha> => {
    const { cidadesDoCatalogo, lojasPorCidade } =
      await import("@/lib/marketplace/cidades-do-catalogo.server");
    // as páginas só aparecem na tela sem lugar; falha ou demora tira só os links (o cache já
    // registrou a causa)
    const semLugar = !data.uf && !data.cidade;
    const lojas = semLugar ? lojasPorCidade().catch(() => []) : Promise.resolve([]);
    let cidades;
    try {
      cidades = await cidadesDoCatalogo();
    } catch {
      // o cache já registrou a causa
      return { ...SEM_LISTA, paginas: paginasDeCidade(await lojas) };
    }
    return {
      disponivel: true,
      atalhos: atalhosDeCidade(cidades),
      estados: estadosComCidade(cidades),
      doEstado: data.uf && ehSiglaDeEstado(data.uf) ? cidadesDoEstado(cidades, data.uf) : [],
      comONome: data.cidade ? cidadesComONome(cidades, data.cidade) : [],
      paginas: paginasDeCidade(await lojas),
    };
  });
