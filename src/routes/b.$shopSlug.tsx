import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Endereço antigo do perfil da loja. Só redireciona (301) para a página atual
 * `/<slug>`, que tem o perfil e o formulário de avaliação (`#avaliar`).
 * A página que existia aqui ficava inteira atrás deste redirecionamento.
 */
export const Route = createFileRoute("/b/$shopSlug")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/$slug",
      params: { slug: params.shopSlug },
      statusCode: 301,
    });
  },
});
