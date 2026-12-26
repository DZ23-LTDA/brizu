import "@/lib/infra/zod-sem-eval";
import { logger } from "@/lib/infra/logger";
import { createStart, createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";

import { erroParaONavegador } from "./lib/infra/erro-para-o-navegador";
import { renderErrorPage } from "./lib/infra/error-page";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";

/** O que uma server function lança só chega ao navegador limpo (erro-para-o-navegador). Primeiro da fila: vê todos. */
const erroLimpoMiddleware = createMiddleware({ type: "function" }).server(async ({ next }) => {
  try {
    return await next();
  } catch (erro) {
    throw erroParaONavegador(erro);
  }
});

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    logger.error("Middleware error", error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

/*
 * P1-CSRF: o TanStack Start instala a proteção de CSRF automaticamente quando
 * `src/start.ts` NÃO existe; criar o arquivo cancela essa instalação. Este
 * arquivo existia sem reintroduzi-la, então todas as server functions do Barber
 * ficaram aceitando requisição cross-site — inclusive as autenticadas, já que o
 * cookie de sessão do Supabase acompanha a requisição. Reintroduzida
 * explicitamente, como já era feito no DZ23 Beleza.
 */
const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

export const startInstance = createStart(() => ({
  functionMiddleware: [erroLimpoMiddleware, attachSupabaseAuth],
  requestMiddleware: [errorMiddleware, csrfMiddleware],
}));
