import type { SitemapEntry } from "@/lib/marketplace/sitemap";

/**
 * Páginas fixas do site que entram no sitemap (src/routes/sitemap[.]xml.ts).
 * Fica fora do arquivo da rota para o teste de metadados das páginas públicas
 * (tests/unit/seo-paginas-publicas.test.ts) conferir a coerência entre o
 * sitemap, o robots.txt e o `robots` de cada página.
 *
 * Rotas autenticadas, login, checkout, previews, APIs e o fluxo /agendar (cujo
 * canonical é a página da empresa) nunca entram aqui.
 */
export const PAGINAS_FIXAS_DO_SITEMAP: readonly SitemapEntry[] = [
  { path: "/", changefreq: "weekly", priority: "1.0" },
  { path: "/funcionalidades", changefreq: "monthly", priority: "0.8" },
  { path: "/planos", changefreq: "weekly", priority: "0.9" },
  { path: "/blog", changefreq: "daily", priority: "0.8" },
  { path: "/sou-cliente", changefreq: "daily", priority: "0.8" },
  { path: "/sobre", changefreq: "monthly", priority: "0.6" },
  { path: "/faq", changefreq: "monthly", priority: "0.7" },
  { path: "/contato", changefreq: "monthly", priority: "0.6" },
  { path: "/ajuda", changefreq: "weekly", priority: "0.5" },
  { path: "/termos", changefreq: "yearly", priority: "0.3" },
  { path: "/politica", changefreq: "yearly", priority: "0.3" },
  { path: "/lgpd", changefreq: "yearly", priority: "0.3" },
];
