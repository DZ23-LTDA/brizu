/**
 * O que /sou-cliente carrega para cada URL (R58 F0.2b). Fica fora do arquivo da rota para o
 * teste provar a regra central: a busca no catálogo SÓ acontece com estado e cidade. Sem
 * eles a página pergunta "onde?" e nenhuma consulta nacional (ou só por estado) é feita.
 */
import type { BarberCatalogResult } from "@/lib/loja/barber-catalog.server";
import type { CidadeDoCatalogo } from "@/lib/marketplace/cidades-do-catalogo";
import type { DadosDaEscolha } from "@/lib/marketplace/escolha-de-cidade.functions";
import { modoDaBusca } from "@/lib/marketplace/escolha-de-cidade";

export type BuscaDaRota = {
  q: string;
  uf: string;
  cidade: string;
  bairro: string;
  servico: string;
  disponibilidade: "" | "sim";
  pagina: number;
  data: string;
};

export type CargaDeSouCliente =
  /** estado + cidade: a lista */
  | { tela: "lista"; resultado: BarberCatalogResult }
  /**
   * a pergunta "onde?":
   *  - "sem-lugar": nenhum lugar na URL (com ou sem termo, serviço ou dia);
   *  - "estado": só o estado, mostra as cidades dele;
   *  - "qual-cidade": só a cidade, e o nome existe em mais de um estado (ou em nenhum);
   *  - "cidade-vazia": estado + cidade sem nenhum estabelecimento e sem outro filtro.
   */
  | {
      tela: "escolha";
      motivo: "sem-lugar" | "estado" | "qual-cidade" | "cidade-vazia";
      escolha: DadosDaEscolha;
    }
  /** só a cidade, e ela existe em um estado só: vai direto para estado + cidade */
  | { tela: "redirecionar"; para: CidadeDoCatalogo };

type Dependencias = {
  buscar: (busca: BuscaDaRota) => Promise<BarberCatalogResult>;
  escolher: (pedido: { uf?: string; cidade?: string }) => Promise<DadosDaEscolha>;
};

export async function carregarSouCliente(
  busca: BuscaDaRota,
  { buscar, escolher }: Dependencias,
): Promise<CargaDeSouCliente> {
  const modo = modoDaBusca(busca);
  if (modo === "lista") {
    const resultado = await buscar(busca);
    const semOutroFiltro =
      !busca.q && !busca.bairro && !busca.servico && !busca.disponibilidade && !busca.data;
    if (resultado.total > 0 || !semOutroFiltro) return { tela: "lista", resultado };
    // cidade sem nenhum estabelecimento: em vez da lista vazia, as cidades do mesmo estado
    return {
      tela: "escolha",
      motivo: "cidade-vazia",
      escolha: await escolher({ uf: busca.uf }),
    };
  }
  if (modo === "estado") {
    return { tela: "escolha", motivo: "estado", escolha: await escolher({ uf: busca.uf }) };
  }
  if (modo === "cidade-sem-estado") {
    const escolha = await escolher({ cidade: busca.cidade });
    const [unica, outra] = escolha.comONome;
    if (unica && !outra) return { tela: "redirecionar", para: unica };
    return { tela: "escolha", motivo: "qual-cidade", escolha };
  }
  return { tela: "escolha", motivo: "sem-lugar", escolha: await escolher({}) };
}
