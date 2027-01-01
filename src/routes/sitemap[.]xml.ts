import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: async () => {
        // só o servidor carrega a leitura (ela usa a chave de serviço)
        const { responderSitemap } = await import("@/lib/conteudo/sitemap-do-site.server");
        return responderSitemap();
      },
    },
  },
});
