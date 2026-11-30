import { createFileRoute } from "@tanstack/react-router";
import { REDIRECIONAMENTOS_LEGADOS } from "@/lib/marketplace/redirecionamentos-legados";

/** Endereço antigo. Regra na tabela única (lib/marketplace/redirecionamentos-legados.ts). */
export const Route = createFileRoute("/esteticas")({
  beforeLoad: () => {
    throw REDIRECIONAMENTOS_LEGADOS.esteticas();
  },
});
