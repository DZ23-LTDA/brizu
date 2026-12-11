import { createFileRoute } from "@tanstack/react-router";
import { REDIRECIONAMENTOS_LEGADOS } from "@/lib/marketplace/redirecionamentos-legados";

/**
 * Endereço antigo do perfil da loja. Só redireciona (301) para a página atual
 * `/<slug>`, que tem o perfil e o formulário de avaliação (`#avaliar`). Regra
 * na tabela única (lib/marketplace/redirecionamentos-legados.ts).
 */
export const Route = createFileRoute("/b/$shopSlug")({
  beforeLoad: ({ params }) => {
    throw REDIRECIONAMENTOS_LEGADOS.perfilCurto(params.shopSlug);
  },
});
