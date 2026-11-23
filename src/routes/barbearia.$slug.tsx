import { createFileRoute, redirect } from "@tanstack/react-router";

/*
 * Endereço antigo do perfil público. O endereço principal agora é
 * https://brizu.com.br/<slug> (src/routes/$slug.tsx); este só redireciona,
 * para links já compartilhados continuarem funcionando.
 */
export const Route = createFileRoute("/barbearia/$slug")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/$slug", params: { slug: params.slug }, statusCode: 301 });
  },
});
