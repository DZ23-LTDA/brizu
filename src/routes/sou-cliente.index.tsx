import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { catalogSearchSchema } from "@/lib/marketplace/search-params";
import { BarberCatalog } from "@/components/catalog/barber-catalog";
import { CatalogErro } from "@/components/catalog/catalogo-erro";
import { EscolhaDeCidade } from "@/components/catalog/escolha-de-cidade";
import { PublicFooter } from "@/components/public/public-footer";
import { PublicHeader } from "@/components/public/public-header";
import { searchBarberCatalog } from "@/lib/loja/barber-catalog.server";
import { carregarEscolhaDeCidade } from "@/lib/marketplace/escolha-de-cidade.functions";
import { carregarSouCliente, type BuscaDaRota } from "@/lib/marketplace/sou-cliente-carga";
import { seoMeta } from "@/lib/conteudo/seo";

/** O perto de mim aberto pela tela de escolha não tem lista da URL por baixo. */
const SEM_RESULTADO = { items: [], tem_mais: false, proximo_cursor: null };

/** Um lote da busca da URL: o primeiro (sem cursor) no loader, os seguintes pelo botão. */
const buscarLote = (busca: BuscaDaRota, cursor?: string) =>
  searchBarberCatalog({
    data: {
      query: busca.q,
      state: busca.uf,
      city: busca.cidade,
      neighborhood: busca.bairro,
      service: busca.servico,
      availability: busca.disponibilidade === "sim" ? true : undefined,
      data: busca.data || undefined,
      cursor,
      pageSize: 20,
    },
  });

export const Route = createFileRoute("/sou-cliente/")({
  validateSearch: catalogSearchSchema,
  loaderDeps: ({ search }) => search,
  loader: async ({ deps }) => {
    // a lista só é pedida ao catálogo com estado e cidade (regra e teste em sou-cliente-carga)
    const carga = await carregarSouCliente(deps, {
      buscar: (busca) => buscarLote(busca),
      escolher: (pedido) => carregarEscolhaDeCidade({ data: pedido }),
    });
    if (carga.tela === "redirecionar") {
      // só a cidade na URL, e ela existe em um estado só: o endereço ganha o estado
      throw redirect({
        to: "/sou-cliente",
        search: { ...deps, uf: carga.para.uf, cidade: carga.para.cidade },
        replace: true,
      });
    }
    return carga;
  },
  head: () =>
    seoMeta({
      title: "Agendar agora — encontre onde agendar perto de você | Brizu",
      description:
        "Busque estabelecimentos por nome, cidade, bairro ou serviço. O agendamento Brizu aparece somente quando o estabelecimento está ativo e com agenda habilitada.",
      path: "/sou-cliente",
    }),
  component: CatalogPage,
  // Falha momentânea da busca (rede, banco lento) não derruba o site inteiro:
  // a pessoa continua na página de busca e pode tentar de novo.
  errorComponent: CatalogErro,
});

function CatalogPage() {
  const carga = Route.useLoaderData();
  const routeSearch = Route.useSearch();
  const search: BuscaDaRota = {
    q: routeSearch.q ?? "",
    uf: routeSearch.uf ?? "",
    cidade: routeSearch.cidade ?? "",
    bairro: routeSearch.bairro ?? "",
    servico: routeSearch.servico ?? "",
    disponibilidade: routeSearch.disponibilidade ?? "",
    data: routeSearch.data ?? "",
  };
  // Chave = parâmetros: nova busca na URL remonta a tela (campos e "perto de mim" zerados).
  const chave = JSON.stringify(search);
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 pb-16 pt-36 sm:pt-40">
        {carga.tela === "lista" ? (
          <BarberCatalog
            key={chave}
            result={carga.resultado}
            search={search}
            pedirMais={(cursor) => buscarLote(search, cursor)}
          />
        ) : (
          <Onde key={chave} busca={search} motivo={carga.motivo} escolha={carga.escolha} />
        )}
      </main>
      <PublicFooter />
    </div>
  );
}

/** Sem cidade na URL: a pergunta "onde?" ou, se a pessoa preferir, o perto de mim. */
function Onde({
  busca,
  motivo,
  escolha,
}: Pick<Parameters<typeof EscolhaDeCidade>[0], "busca" | "motivo" | "escolha">) {
  const [perto, setPerto] = useState<{ ligado: boolean; aviso?: string }>({ ligado: false });
  return perto.ligado ? (
    <BarberCatalog
      result={SEM_RESULTADO}
      search={busca}
      pedirMais={(cursor) => buscarLote(busca, cursor)}
      semLugar
      aoVoltarParaAEscolha={(aviso) => setPerto({ ligado: false, aviso })}
    />
  ) : (
    <EscolhaDeCidade
      busca={busca}
      motivo={motivo}
      escolha={escolha}
      avisoDaLocalizacao={perto.aviso}
      aoUsarLocalizacao={() => setPerto({ ligado: true })}
    />
  );
}
