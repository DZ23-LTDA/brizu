import { createFileRoute } from "@tanstack/react-router";

import { ContinuarPeloLink } from "@/components/auth/continuar-pelo-link";
import { usarVoltaDoLink } from "@/lib/conta/volta-do-link";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/auth/entrar-pelo-link")({
  // o link vem no # do endereço, que só o navegador vê
  ssr: false,
  head: () => privatePageMeta("Entrar | Brizu"),
  component: EntrarPeloLink,
});

function EntrarPeloLink() {
  return (
    <ContinuarPeloLink
      titulo="Entrar no Brizu"
      texto="Toque em Continuar para entrar na sua conta. Por segurança, ela pode sair dos outros aparelhos."
      tipo="magiclink"
      aoEntrar={() => {
        // recarrega: o login pede o segundo fator, se houver, e leva a pessoa para onde ela ia
        const destino = usarVoltaDoLink() ?? "/escolher-contexto";
        window.location.replace(`/login?redirect=${encodeURIComponent(destino)}`);
      }}
    />
  );
}
