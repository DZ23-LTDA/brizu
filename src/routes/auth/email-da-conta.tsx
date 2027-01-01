import { createFileRoute, Link } from "@tanstack/react-router";

import { Moldura } from "@/components/auth/moldura";
import { CartaoEmailDaConta } from "@/components/conta/cartao-email-da-conta";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useTokenDoEndereco } from "@/hooks/use-token-do-endereco";
import { temEmailVerdadeiro } from "@/lib/conta/email-verdadeiro";
import { lerLinkDaCaixa, venceu } from "@/lib/conta/link-da-caixa";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/auth/email-da-conta")({
  // o que prova a caixa vem no # do endereço, que só o navegador vê
  ssr: false,
  head: () => privatePageMeta("Colocar o e-mail na conta | Brizu"),
  component: EmailDaConta,
});

/** "Continuar por aqui", do e-mail com o código. O e-mail vai para a conta de quem abriu; quem pediu não ganha nada. */
function EmailDaConta() {
  const link = useTokenDoEndereco();
  if (link === undefined) return null;

  // o link vem antes da sessão: sem ele não há o que perguntar à conta, e o aviso aparece mesmo com o Auth fora do ar
  const lido = lerLinkDaCaixa(link);
  if (!lido || venceu(lido)) {
    return (
      <Moldura
        titulo="Este link não vale mais"
        texto="Ele venceu ou veio incompleto. Peça um código novo no seu perfil."
      >
        <Button asChild className="min-h-11 w-full">
          <Link to="/app/perfil">Abrir o perfil</Link>
        </Button>
      </Moldura>
    );
  }
  return <ComLink link={link} email={lido.email} />;
}

function ComLink({ link, email }: { link: string; email: string }) {
  const { user, loading } = useAuth();
  if (loading) return null;

  if (!user) {
    return (
      <Moldura
        titulo="Entre primeiro na sua conta"
        texto="Entre pelo WhatsApp neste aparelho e abra de novo o link do e-mail. Ele continua valendo."
      >
        <Button asChild className="min-h-11 w-full">
          <Link to="/login">Abrir a tela de entrada</Link>
        </Button>
      </Moldura>
    );
  }
  if (temEmailVerdadeiro(user)) {
    return (
      <Moldura
        titulo="Esta conta já tem e-mail"
        texto="Se não foi você quem pediu este link, ignore: nada mudou."
      >
        <Button asChild className="min-h-11 w-full">
          <Link to="/app/perfil">Abrir o perfil</Link>
        </Button>
      </Moldura>
    );
  }
  return (
    <main className="mx-auto max-w-md p-4 pt-10">
      <h1 className="sr-only">Colocar o e-mail na conta</h1>
      <CartaoEmailDaConta doLink={{ link, email }} />
      <Button asChild variant="ghost" className="mt-2 min-h-11 w-full">
        <Link to="/app/perfil">Pedir outro código no perfil</Link>
      </Button>
    </main>
  );
}
