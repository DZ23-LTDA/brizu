/**
 * Leitura PÚBLICA da política de cancelamento do estabelecimento, para o cliente
 * ver antes de agendar (passo de dados do /agendar e página do estabelecimento).
 *
 * A tabela só é legível por membro, então a leitura passa pelo servidor (service
 * role), com limite por IP. As regras e o que sai estão em
 * politica-publica.server.ts, que os testes exercitam sem banco.
 */
import { createServerFn } from "@tanstack/react-start";
import { slugDaPolitica, type RespostaDaPolitica } from "@/lib/loja/politica-publica";

export type { RespostaDaPolitica };

export const lerPoliticaPublica = createServerFn({ method: "GET" })
  .validator((value: unknown) => {
    const { slug } = (value ?? {}) as { slug?: unknown };
    return { slug: slugDaPolitica.parse(slug) };
  })
  .handler(async ({ data }): Promise<RespostaDaPolitica> => {
    const servidor = await import("@/lib/loja/politica-publica.server");
    return servidor.lerPoliticaPublica(data.slug, await servidor.fontesReais());
  });
