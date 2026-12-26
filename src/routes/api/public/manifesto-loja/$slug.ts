/**
 * GET /api/public/manifesto-loja/<slug>
 *
 * Manifesto do PWA para quem instala o app a partir da página de uma loja (R086):
 * nome da loja, abre na página dela e não tem atalho para o diretório. O PwaShell
 * troca o <link rel="manifest"> para cá em /<slug> e /agendar/<slug>
 * (src/lib/infra/manifesto-da-loja.ts).
 *
 * Slug fora do formato não chega ao banco. "Não existe" e "não publicada" dão o
 * MESMO 404, sem cache público (nada distingue os dois). Cache curto no 200: o nome
 * da loja pode mudar.
 */
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { manifestoDaLoja } from "@/lib/infra/manifesto-da-loja";
import { FORMATO_DO_SLUG } from "@/lib/loja/slugs-reservados";

function naoEncontrado(): Response {
  return new Response("Não encontrado", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

export const Route = createFileRoute("/api/public/manifesto-loja/$slug")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (!FORMATO_DO_SLUG.test(params.slug)) return naoEncontrado();
        const rl = await checkRateLimit(`manifesto-loja:${getClientIp(request)}`, 3000, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { lerIdentidadeDaLojaPublicada } = await import("@/lib/loja/barber-catalog.server");
        let loja: Awaited<ReturnType<typeof lerIdentidadeDaLojaPublicada>>;
        try {
          loja = await lerIdentidadeDaLojaPublicada(params.slug);
        } catch {
          return new Response("Indisponível", {
            status: 503,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          });
        }
        if (!loja) return naoEncontrado();
        return new Response(JSON.stringify(manifestoDaLoja(loja)), {
          headers: {
            "content-type": "application/manifest+json; charset=utf-8",
            "cache-control": "public, max-age=300",
          },
        });
      },
    },
  },
});
