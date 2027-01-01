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
 * | /esteticas        | /sou-cliente   | 301 (vertical descontinuada)  |
 * | /saloes           | /sou-cliente   | 301 (vertical descontinuada)  |
 *
 * /esteticas e /saloes eram temporários (307); viraram 301 permanentes porque
 * as páginas de vertical foram descontinuadas e absorvidas pelo marketplace
 * /sou-cliente — status consistente com os outros legados, passando a
 * relevância de busca ao destino. Ambos usam replace: true para o "Voltar" não
 * cair de novo no redirect. Trade-off assumido: um 301 é cacheado por
 * browser/CDN/buscador; se um dia existir uma landing de SEO própria para
 * "estética"/"salão", ela precisará de um caminho novo (não a reativação destes).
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
      },
      statusCode: 301,
    }),
  /** /barbearia/:slug: o perfil público agora mora em /:slug. */
  barbearia: (slug: string) => redirect({ to: "/$slug", params: { slug }, statusCode: 301 }),
  /** /b/:slug: outro endereço antigo do perfil público (a página que existia
   *  aqui foi apagada; o formulário de avaliação mora em /:slug#avaliar). */
  perfilCurto: (slug: string) => redirect({ to: "/$slug", params: { slug }, statusCode: 301 }),
  /** /esteticas: vertical descontinuada; 301 permanente para o marketplace. */
  esteticas: () => redirect({ to: "/sou-cliente", statusCode: 301, replace: true }),
  /** /saloes: vertical descontinuada; 301 permanente para o marketplace. */
  saloes: () => redirect({ to: "/sou-cliente", statusCode: 301, replace: true }),
} as const;
