/**
 * Host canônico: só brizu.com.br (sem www) é indexável. O www é redirecionado no
 * servidor; em qualquer outro host (previews, localhost, um proxy que pule o
 * redirect) o servidor responde o HTML com `X-Robots-Tag: noindex, nofollow`
 * (withNonCanonicalNoindex, src/server.ts). A regra é só do servidor: nada é
 * injetado no head pelo cliente, que deixaria duas metas robots na página.
 */
const CANONICAL_HOSTS = ["brizu.com.br"] as const;

export function isCanonicalHost(host?: string | null): boolean {
  if (!host) return false;
  const clean = host.toLowerCase().split(":")[0].trim();
  return (CANONICAL_HOSTS as readonly string[]).includes(clean);
}
