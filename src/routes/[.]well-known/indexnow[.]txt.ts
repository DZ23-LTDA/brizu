/**
 * GET /.well-known/indexnow.txt — arquivo de verificação do IndexNow (Bing, Yandex, Seznam;
 * o índice do Bing alimenta a busca do ChatGPT e do Copilot).
 *
 * O IndexNow confere que a chave enviada em cada aviso é a mesma publicada no
 * site (parâmetro keyLocation = https://brizu.com.br/.well-known/indexnow.txt). A chave vem
 * de INDEXNOW_KEY; sem ela (ou fora do formato oficial: 8 a 128 caracteres
 * a-z, A-Z, 0-9 e "-"), a rota responde 404 e nenhum aviso é aceito.
 * Os avisos são enviados por scripts/indexnow-enviar.mjs.
 */
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbientePublico } from "@/lib/config/publico";

export const CHAVE_INDEXNOW = /^[A-Za-z0-9-]{8,128}$/;

export const Route = createFileRoute("/.well-known/indexnow.txt")({
  server: {
    handlers: {
      GET: async () => {
        const chave = lerAmbientePublico("INDEXNOW_KEY")?.trim() ?? "";
        if (!CHAVE_INDEXNOW.test(chave)) {
          return new Response("Not found", {
            status: 404,
            headers: { "Cache-Control": "no-store" },
          });
        }
        return new Response(chave, {
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      },
    },
  },
});
