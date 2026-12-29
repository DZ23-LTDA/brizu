import { createFileRoute } from "@tanstack/react-router";
import { EntradaComSegundoFator } from "@/components/auth/entrada-com-segundo-fator";
import { useExigirSenhaNova } from "@/hooks/use-exigir-senha-nova";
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
  const exigirSenhaNova = useExigirSenhaNova();
  // página nova: tudo é conferido de novo com a sessão completa
  const seguir = async () => {
    if (await exigirSenhaNova()) return;
    window.location.replace(destinoDepoisDoSegundoFator(redirect));
  };
  return <EntradaComSegundoFator onPronto={() => void seguir()} />;
}
