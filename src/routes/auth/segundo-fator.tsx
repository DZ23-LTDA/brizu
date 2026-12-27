import { createFileRoute } from "@tanstack/react-router";
import { EntradaComSegundoFator } from "@/components/auth/entrada-com-segundo-fator";
import { destinoDepoisDoSegundoFator } from "@/lib/conta/segundo-fator-na-entrada";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/auth/segundo-fator")({
  // a sessão só existe no navegador
  ssr: false,
  validateSearch: (busca: Record<string, unknown>): { redirect?: string } => ({
    redirect: typeof busca.redirect === "string" ? busca.redirect : undefined,
  }),
  head: () => privatePageMeta("Confirme que é você | Brizu"),
  component: SegundoFatorNaEntrada,
});

function SegundoFatorNaEntrada() {
  const { redirect } = Route.useSearch();
  return (
    // página nova: tudo é conferido de novo com a sessão completa
    <EntradaComSegundoFator
      onPronto={() => window.location.replace(destinoDepoisDoSegundoFator(redirect))}
    />
  );
}
