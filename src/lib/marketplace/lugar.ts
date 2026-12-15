import type { QueryClient } from "@tanstack/react-query";
import { listMarketplaceShops } from "@/lib/marketplace/marketplace.functions";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { prettyFromSlug } from "@/lib/marketplace/verticals";
import { ufName } from "@/lib/marketplace/uf";
import { jsonLdScript, shopListJsonLd } from "@/lib/marketplace/jsonld";
import { seoMeta, siteOrigin } from "@/lib/conteudo/seo";
import { cidadeIndexavel } from "@/lib/marketplace/indice-de-cidades";

/**
 * Página do marketplace por lugar — fonte única do loader, do head (SEO) e dos
 * textos das três rotas públicas (o corpo é PaginaDeLugar, em
 * components/marketplace/pagina-de-lugar.tsx):
 *
 *   /buscar/:uf/:cidade      cidade com UF (a indexável, publicada no sitemap)
 *   /sou-cliente/:cidade     cidade sem UF (histórica, fica fora do índice)
 *   /sou-cliente/uf/:uf      estado
 *
 * Cada arquivo de rota só declara o caminho e qual destes lugares ele é; os
 * textos, a chave de cache, o filtro e as travas do explorador vivem aqui.
 */
export type Lugar =
  | { tipo: "uf-cidade"; uf: string; cidade: string }
  | { tipo: "cidade"; cidade: string }
  | { tipo: "uf"; uf: string };

export type DadosDoLugar = Awaited<ReturnType<typeof listMarketplaceShops>>;

/** Chave de cache e filtro da consulta (cidade em minúsculas, UF em maiúsculas). */
function consultaDoLugar(lugar: Lugar) {
  switch (lugar.tipo) {
    case "uf-cidade": {
      const cidade = lugar.cidade.toLowerCase();
      const uf = lugar.uf.toUpperCase();
      return { chave: ["uf-cidade", uf, cidade], filtro: { uf, cidade } };
    }
    case "cidade": {
      const cidade = lugar.cidade.toLowerCase();
      return { chave: ["cidade", cidade], filtro: { cidade } };
    }
    case "uf": {
      const uf = lugar.uf.toUpperCase();
      return { chave: ["uf", uf], filtro: { uf } };
    }
  }
}

/**
 * Falha ao ler as lojas NÃO é "lugar sem lojas" (TEC-16): a leitura que falha
 * vira erro do loader, e a página responde 500 com "Tentar novamente" em vez de
 * uma lista vazia indexável. Para o buscador, 5xx é indisponibilidade passageira;
 * uma página vazia com 200 diria que a cidade não tem negócios. O erro também
 * não fica no cache como dado: a próxima tentativa lê de novo.
 */
export class FalhaAoCarregarLugar extends Error {
  constructor() {
    super("Não foi possível carregar os estabelecimentos deste lugar agora.");
    this.name = "FalhaAoCarregarLugar";
  }
}

export function carregarLugar(queryClient: QueryClient, lugar: Lugar): Promise<DadosDoLugar> {
  const { chave, filtro } = consultaDoLugar(lugar);
  return queryClient.ensureQueryData({
    queryKey: ["marketplace", "shops", ...chave],
    // falha aparece logo (500 com Tentar novamente), sem repetir contra um banco fora do ar
    retry: false,
    queryFn: async () => {
      const dados = await listMarketplaceShops({ data: filtro });
      if (!dados.ok) throw new FalhaAoCarregarLugar();
      return dados;
    },
  });
}

/** Lugar lido com sucesso e sem nenhum negócio elegível. */
function lugarVazio(dados: DadosDoLugar | undefined): boolean {
  return !!dados?.ok && dados.shops.length === 0;
}

/**
 * G4: cidade lida com sucesso e com menos lojas ativas do que o mínimo para o
 * índice (inclui a vazia). A página continua no ar, fora do índice e do sitemap,
 * com o convite para indicar um salão.
 */
export function cidadeRasa(dados: DadosDoLugar | undefined): boolean {
  return !!dados?.ok && !cidadeIndexavel(dados.shops.length);
}

/** Nome da cidade: o que o servidor achou, ou o slug embelezado. */
function nomeDaCidade(cidade: string, dados: DadosDoLugar | undefined): string {
  return (dados?.ok ? dados.cityName : null) ?? prettyFromSlug(cidade);
}

/** Tudo o que a página escreve sobre o lugar (SEO, título, trilha, travas). */
export function textosDoLugar(lugar: Lugar, dados: DadosDoLugar | undefined) {
  const produto = CURRENT_VERTICAL.productName;
  switch (lugar.tipo) {
    case "uf-cidade": {
      const cidade = nomeDaCidade(lugar.cidade, dados);
      const estado = ufName(lugar.uf);
      return {
        titulo: `Beleza e bem-estar em ${cidade}, ${estado} — ${produto}`,
        descricao: `Negócios de beleza e bem-estar em ${cidade} (${estado}): serviços, avaliações reais e agendamento online.`,
        caminho: `/buscar/${lugar.uf.toLowerCase()}/${lugar.cidade.toLowerCase()}`,
        foraDoIndice: false,
        nomeDaLista: `Beleza e bem-estar em ${cidade}, ${estado}`,
        nomeNaTela: `${cidade}, ${estado}`,
        voltar: "Todas as cidades",
        lockedCity: cidade,
        lockedUf: lugar.uf.toUpperCase(),
      };
    }
    case "cidade": {
      const cidade = nomeDaCidade(lugar.cidade, dados);
      return {
        titulo: `Beleza e bem-estar em ${cidade} — ${produto}`,
        descricao: `Compare negócios de beleza e bem-estar em ${cidade}: serviços, avaliações reais e agendamento online em segundos.`,
        caminho: `/sou-cliente/${lugar.cidade.toLowerCase()}`,
        // Rota histórica sem UF, pode ser ambígua: a indexável é /buscar/:uf/:cidade.
        foraDoIndice: true,
        nomeDaLista: `Beleza e bem-estar em ${cidade}`,
        nomeNaTela: cidade,
        voltar: "Todas as cidades",
        lockedCity: cidade,
        lockedUf: undefined,
      };
    }
    case "uf": {
      const estado = ufName(lugar.uf);
      return {
        titulo: `Beleza e bem-estar em ${estado} — ${produto}`,
        descricao: `Descubra negócios de beleza e bem-estar em ${estado}, por cidade e por especialidade.`,
        caminho: `/sou-cliente/uf/${lugar.uf.toLowerCase()}`,
        foraDoIndice: false,
        nomeDaLista: `Beleza e bem-estar em ${estado}`,
        nomeNaTela: estado,
        voltar: "Voltar ao marketplace",
        lockedCity: undefined,
        lockedUf: lugar.uf.toUpperCase(),
      };
    }
  }
}

export function headDoLugar(lugar: Lugar, dados: DadosDoLugar | undefined) {
  const t = textosDoLugar(lugar, dados);
  // Lugar sem negócio suficiente: a página continua útil para quem chega (mostra
  // as lojas que houver e o convite para indicar um salão), mas sai do índice; não
  // é página de resultado para o buscador. Cidade: menos de
  // LOJAS_MINIMAS_PARA_INDICE lojas ativas (G4); UF: nenhuma. Falha de leitura nem
  // chega aqui (erro).
  const foraDoIndice =
    t.foraDoIndice || (lugar.tipo === "uf" ? lugarVazio(dados) : cidadeRasa(dados));
  return {
    ...seoMeta({
      title: t.titulo,
      description: t.descricao,
      path: t.caminho,
      ...(foraDoIndice ? { noindex: true } : {}),
    }),
    scripts: [
      jsonLdScript(
        shopListJsonLd({
          name: t.nomeDaLista,
          origin: siteOrigin(),
          shops: dados?.ok ? dados.shops : [],
        }),
      ),
    ],
  };
}
