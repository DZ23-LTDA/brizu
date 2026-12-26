import { createFileRoute } from "@tanstack/react-router";
import { marketplaceSearchSchema } from "@/lib/marketplace/search-params";
import { REDIRECIONAMENTOS_LEGADOS } from "@/lib/marketplace/redirecionamentos-legados";

/**
 * `/buscar` (sem cidade) era uma segunda tela de busca, com outro visual e sem
 * "perto de mim", duplicando `/sou-cliente`. Agora o cliente tem uma busca só:
 * este endereço redireciona para `/sou-cliente` levando os mesmos filtros, para
 * links antigos continuarem funcionando. Regra na tabela única
 * (lib/marketplace/redirecionamentos-legados.ts).
 *
 * As páginas de cidade `/buscar/:uf/:cidade` continuam (são as indexáveis do
 * sitemap).
 */
export const Route = createFileRoute("/buscar/")({
  // Sem validateSearch: com ele o router primeiro "normaliza" a busca (307 para
  // o próprio /buscar com uf= e cidade= vazios) e só no segundo pulo vinha o
  // 301. Lendo a busca crua aqui, o primeiro e único pulo já é o 301.
  beforeLoad: ({ location }) => {
    // busca malformada nunca vira erro de rota: cai na busca vazia e redireciona
    const lida = marketplaceSearchSchema.safeParse(location.search ?? {});
    throw REDIRECIONAMENTOS_LEGADOS.buscar(
      lida.success ? lida.data : marketplaceSearchSchema.parse({}),
    );
  },
});
