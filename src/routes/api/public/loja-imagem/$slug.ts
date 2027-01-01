/**
 * GET /api/public/loja-imagem/<slug>
 *
 * Endereço PERMANENTE da foto de uma empresa publicada. A foto fica guardada
 * com link assinado que vence em dias; o Google, as IAs e as prévias do
 * WhatsApp/redes guardariam um link morto. Este endereço nunca muda: a cada
 * pedido redireciona para a versão assinada atual.
 *
 * Só empresa publicada no catálogo (a mesma consulta da página pública);
 * nada de foto de empresa não publicada.
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";

const SLUG = /^[a-z0-9-]{1,160}$/;

/**
 * Só redireciona para o armazenamento do próprio Brizu (o link assinado é
 * gerado pelo servidor). Nunca vira redirecionamento aberto para outro site.
 */
export function destinoDoNossoArmazenamento(destino: string, base = lerAmbiente("SUPABASE_URL")) {
  if (!base) return false;
  try {
    const alvo = new URL(destino);
    const nosso = new URL(base);
    return (
      (alvo.protocol === "https:" || alvo.protocol === "http:") &&
      alvo.host === nosso.host &&
      alvo.pathname.startsWith("/storage/v1/")
    );
  } catch {
    return false;
  }
}

function naoEncontrada(): Response {
  return new Response("Imagem não encontrada", {
    status: 404,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}

export const Route = createFileRoute("/api/public/loja-imagem/$slug")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (!SLUG.test(params.slug)) return naoEncontrada();
        const rl = await checkRateLimit(`loja-imagem:${getClientIp(request)}`, 3000, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { getBarberCatalogProfile } = await import("@/lib/loja/barber-catalog.server");
        let perfil: Awaited<ReturnType<typeof getBarberCatalogProfile>> | null = null;
        try {
          perfil = await getBarberCatalogProfile({ data: { slug: params.slug } });
        } catch {
          return new Response("Indisponível", { status: 503 });
        }
        // Só empresa publicada: pré-cadastro aprovado mas não publicado não expõe foto.
        if (perfil?.published !== true) return naoEncontrada();
        const destino = perfil.image_url;
        if (!destino || !destinoDoNossoArmazenamento(destino)) return naoEncontrada();
        return new Response(null, {
          status: 302,
          headers: {
            Location: destino,
            // curto: se a empresa sair do ar ou trocar a foto, muda rápido
            "cache-control": "public, max-age=300",
          },
        });
      },
    },
  },
});
