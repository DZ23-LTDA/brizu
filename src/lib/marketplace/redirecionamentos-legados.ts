import { redirect } from "@tanstack/react-router";

/** O que /buscar ainda aproveita da busca antiga. */
type BuscaAntiga = { q: string; uf: string; cidade: string };

/**
 * Endereços antigos do marketplace e para onde cada um vai — a tabela única.
 * Os arquivos de rota (buscar.index.tsx, barbearia.$slug.tsx, b.$shopSlug.tsx,
 * esteticas.tsx, saloes.tsx) só chamam a entrada correspondente; mudar destino ou status é
 * aqui, e o teste tests/unit/redirecionamentos-legados.test.ts confere todos.
 *
 * | endereço antigo   | destino        | status                        |
 * |-------------------|----------------|-------------------------------|
 * | /buscar           | /sou-cliente   | 301, leva busca, UF e cidade  |
 * | /barbearia/:slug  | /:slug         | 301 (perfil público da loja)  |
 * | /b/:slug          | /:slug         | 301 (perfil público da loja)  |
 * | /esteticas        | /sou-cliente   | padrão do router (307)        |
 * | /saloes           | /sou-cliente   | padrão do router (307)        |
 *
 * /esteticas e /saloes ficaram sem status definido desde a origem (o padrão é
 * temporário, 307): mantidos assim de propósito, para a unificação não mudar
 * nenhum comportamento visível. Torná-los 301 é uma decisão separada.
 */
export const REDIRECIONAMENTOS_LEGADOS = {
  /** /buscar (sem cidade): a busca do cliente é uma só, /sou-cliente. */
  buscar: (search: BuscaAntiga) =>
    redirect({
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
    }),
  /** /barbearia/:slug: o perfil público agora mora em /:slug. */
  barbearia: (slug: string) => redirect({ to: "/$slug", params: { slug }, statusCode: 301 }),
  /** /b/:slug: outro endereço antigo do perfil público (a página que existia
   *  aqui foi apagada; o formulário de avaliação mora em /:slug#avaliar). */
  perfilCurto: (slug: string) => redirect({ to: "/$slug", params: { slug }, statusCode: 301 }),
  /** /esteticas: página de vertical antiga. */
  esteticas: () => redirect({ to: "/sou-cliente", replace: true }),
  /** /saloes: página de vertical antiga. */
  saloes: () => redirect({ to: "/sou-cliente" }),
} as const;
