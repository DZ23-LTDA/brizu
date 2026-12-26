/**
 * GET /api/public/sitemap/xml: endereço antigo do mapa do site. Montava uma lista própria, que a API
 * cortava em 1.000 lojas sem avisar. O mapa é um só, /sitemap.xml; buscador que guardou este endereço é
 * levado para lá, para sempre.
 */
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/sitemap/xml")({
  server: {
    handlers: {
      GET: () => new Response(null, { status: 301, headers: { Location: "/sitemap.xml" } }),
    },
  },
});
