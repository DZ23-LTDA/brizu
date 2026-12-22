import { FORMATO_DO_SLUG } from "@/lib/loja/slugs-reservados";

/*
 * R086: quem instala o app a partir da página de uma loja (/<slug> ou /agendar/<slug>)
 * recebe um manifesto DAQUELA loja: abre na página dela e não tem atalho para o
 * diretório (busca, outras lojas). Nas demais páginas nada muda: /admin e /app têm o
 * manifesto da área, o resto do site o manifesto do Brizu.
 */

export type AreaDoPwa = "admin" | "app" | "site";

/** Ícones do Brizu (os mesmos de public/manifest-site.json; um teste confere). */
export const ICONES_DO_BRIZU = [
  { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
  { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
  { src: "/brand/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
  { src: "/brand/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
] as const;

const MANIFESTO_DA_AREA: Record<AreaDoPwa, string> = {
  admin: "/manifest-admin.json",
  app: "/manifest-app.json",
  site: "/manifest-site.json",
};

/** Endereço do manifesto de uma loja (rota src/routes/api/public/manifesto-loja/$slug.ts). */
export function enderecoDoManifestoDaLoja(slug: string): string {
  return `/api/public/manifesto-loja/${slug}`;
}

/** Rota casada, como o roteador a descreve (só o que a escolha precisa). */
export type RotaCasada = {
  routeId: string;
  params: Record<string, string | undefined>;
  status: string;
  loaderData?: unknown;
};

/**
 * Rotas da página da loja, o parâmetro que guarda o endereço dela e como saber que a loja
 * publicada foi confirmada. A página da loja dá 404 sem ela (status notFound); o
 * /agendar carrega mesmo sem loja, e só traz o nome quando o perfil publicado existe.
 */
const ROTAS_DA_LOJA: Record<string, { param: string; confirmada: (dados: unknown) => boolean }> = {
  "/$slug": { param: "slug", confirmada: (dados) => dados != null },
  "/agendar/$shopSlug": {
    param: "shopSlug",
    confirmada: (dados) => {
      const nome = (dados as { nome?: unknown } | null | undefined)?.nome;
      return typeof nome === "string" && nome.trim() !== "";
    },
  },
};

/**
 * Qual manifesto vale para a tela atual. /admin e /app vêm primeiro e não dependem de
 * onde a pessoa estava antes: a navegação entre áreas nunca "gruda" o manifesto da loja.
 * A loja só vale com a página carregada de verdade e a loja publicada confirmada: link
 * errado, loja não publicada (404 da vitrine) ou /agendar sem loja ficam com o do site.
 */
export function escolherManifesto(
  pathname: string,
  rotas: readonly RotaCasada[],
): { area: AreaDoPwa; href: string } {
  if (pathname === "/admin" || pathname.startsWith("/admin/"))
    return { area: "admin", href: MANIFESTO_DA_AREA.admin };
  if (pathname === "/app" || pathname.startsWith("/app/"))
    return { area: "app", href: MANIFESTO_DA_AREA.app };
  for (const rota of rotas) {
    const regra = ROTAS_DA_LOJA[rota.routeId];
    if (!regra || rota.status !== "success" || !regra.confirmada(rota.loaderData)) continue;
    const slug = rota.params[regra.param];
    if (slug && FORMATO_DO_SLUG.test(slug))
      return { area: "site", href: enderecoDoManifestoDaLoja(slug) };
  }
  return { area: "site", href: MANIFESTO_DA_AREA.site };
}

/** Nome curto da tela inicial: até 30 caracteres, cortando no espaço quando dá. */
function nomeCurto(nome: string): string {
  const limpo = nome.trim().replace(/\s+/g, " ");
  if (limpo.length <= 30) return limpo;
  const corte = limpo.slice(0, 29);
  const espaco = corte.lastIndexOf(" ");
  return `${(espaco >= 12 ? corte.slice(0, espaco) : corte).trimEnd()}…`;
}

/**
 * Manifesto de uma loja publicada: nome dela, abre na página dela (scope "/" para
 * cobrir /agendar/<slug>), atalho só para agendar quando a loja agenda online e
 * nada do diretório.
 */
export function manifestoDaLoja(loja: { slug: string; nome: string; podeAgendar: boolean }) {
  const inicio = `/${loja.slug}?source=pwa-loja`;
  return {
    name: loja.nome,
    short_name: nomeCurto(loja.nome),
    id: inicio,
    start_url: inicio,
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    orientation: "portrait",
    theme_color: "#141B2D",
    background_color: "#141B2D",
    lang: "pt-BR",
    description: `Agende com ${loja.nome} pelo Brizu.`,
    categories: ["lifestyle"],
    icons: ICONES_DO_BRIZU,
    shortcuts: loja.podeAgendar
      ? [
          {
            name: "Agendar",
            short_name: "Agendar",
            url: `/agendar/${loja.slug}?source=pwa-atalho`,
            icons: [{ src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" }],
          },
        ]
      : [],
  };
}
