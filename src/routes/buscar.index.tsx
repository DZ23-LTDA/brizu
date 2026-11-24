import { createFileRoute, redirect } from "@tanstack/react-router";
import { marketplaceSearchSchema } from "@/lib/marketplace/search-params";

/**
 * `/buscar` (sem cidade) era uma segunda tela de busca, com outro visual e sem
 * "perto de mim", duplicando `/sou-cliente`. Agora o cliente tem uma busca só:
 * este endereço redireciona para `/sou-cliente` levando os mesmos filtros, para
 * links antigos continuarem funcionando.
 *
 * As páginas de cidade `/buscar/:uf/:cidade` continuam (são as indexáveis do
 * sitemap).
 */
export const Route = createFileRoute("/buscar/")({
  validateSearch: marketplaceSearchSchema,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: "/sou-cliente",
      search: {
        q: search.q,
        uf: search.uf.toUpperCase().slice(0, 2),
        cidade: search.cidade,
        bairro: "",
        servico: "",
        disponibilidade: "",
        pagina: 1,
      },
      statusCode: 301,
    });
  },
});
