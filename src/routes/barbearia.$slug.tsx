import { createFileRoute } from "@tanstack/react-router";
import { REDIRECIONAMENTOS_LEGADOS } from "@/lib/marketplace/redirecionamentos-legados";

/*
 * Endereço antigo do perfil público. O endereço principal agora é
 * https://brizu.com.br/<slug> (src/routes/$slug.tsx); este só redireciona,
 * para links já compartilhados continuarem funcionando. Regra na tabela única
 * (lib/marketplace/redirecionamentos-legados.ts).
 */
export const Route = createFileRoute("/barbearia/$slug")({
  beforeLoad: ({ params }) => {
    throw REDIRECIONAMENTOS_LEGADOS.barbearia(params.slug);
  },
});
