import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { ContinuarPeloLink } from "@/components/auth/continuar-pelo-link";
import { guardarSessaoDoLink } from "@/lib/conta/sessao-do-link";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/auth/senha-nova")({
  // o link vem no # do endereço, que só o navegador vê
  ssr: false,
  head: () => privatePageMeta("Recuperar a conta | Brizu"),
  component: SenhaNovaPeloLink,
});

function SenhaNovaPeloLink() {
  const navigate = useNavigate();
  return (
    <ContinuarPeloLink
      titulo="Recuperar a conta"
      texto="Toque em Continuar para escolher uma senha nova. Por segurança, sua conta pode sair dos outros aparelhos."
      tipo="recovery"
      aoEntrar={(accessToken) => {
        guardarSessaoDoLink(accessToken);
        void navigate({ to: "/reset-password", replace: true });
      }}
    />
  );
}
