import { CHAVE_LEMBRAR_EMAIL } from "@/lib/comum/chaves-locais";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ShieldAlert, LogOut, Home, Loader2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { logoutWithLocalCleanup } from "@/lib/conta/logout";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { supabase } from "@/integrations/supabase/client";

/**
 * Fim de linha honesto para quem entrou com uma conta que não tem o papel pedido.
 *
 * POR QUE ESTA ROTA EXISTE AQUI (R1-bis, GOAL-NEXT-01)
 *
 * O guard de papel (`guardaDePapel`) deixou de ser fail-open — antes, se
 * `getMyRoles()` falhasse, a rota abria. Agora ele redireciona para cá quando
 * não consegue provar que o papel permite, e para `semPermissao` quando prova
 * que não permite.
 *
 * Só que o Barber **não tinha** esta rota: o redirect caía em 404. Medido em
 * produção:
 *   adm.dz23.com.br/sem-acesso ........ 404
 *   brizu.com.br/sem-acesso .. 404
 *
 * Ou seja: fechar a brecha de autorização mandava a pessoa para "página não
 * encontrada". Pior que a explicação honesta e mais confuso que o loop antigo.
 *
 * O Beleza já tinha esta tela (P1-15); aqui ela vem adaptada ao Barber, com as
 * mesmas razões: rota PÚBLICA de propósito — ela precisa funcionar exatamente no
 * caso em que o painel se recusa a montar; se dependesse do mesmo guard,
 * herdaria o mesmo problema.
 *
 * Não é afrouxamento: a autoridade continua sendo o servidor (RLS e RPCs). Esta
 * tela só explica a recusa e oferece saída.
 */
export const Route = createFileRoute("/sem-acesso")({
  head: () =>
    privatePageMeta(
      "Acesso não liberado — Brizu",
      "Página de orientação para contas sem acesso ao painel Brizu.",
    ),
  component: SemAcessoPage,
});

function SemAcessoPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [saindo, setSaindo] = useState(false);

  async function sair() {
    setSaindo(true);
    try {
      await logoutWithLocalCleanup({
        signOut: () => supabase.auth.signOut({ scope: "local" }),
        clearLocalState: () => {
          try {
            // Mesmas chaves que o app usa para "lembrar" estado de sessão.
            localStorage.removeItem(CHAVE_LEMBRAR_EMAIL);
          } catch {
            /* storage bloqueado: seguir com o logout */
          }
        },
      });
      void navigate({ to: "/login", replace: true });
    } finally {
      setSaindo(false);
    }
  }

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background p-6">
      <div className="w-full max-w-md space-y-4 text-center">
        <ShieldAlert className="mx-auto h-8 w-8 text-gold-ink" aria-hidden="true" />
        <h1 className="text-xl font-bold">Sua conta não tem acesso a esta área</h1>
        <p className="text-sm text-muted-foreground">
          Você entrou{user?.email ? ` como ${user.email}` : ""}, mas essa conta não tem o papel
          necessário para esta parte do Brizu.
          {/*
            Duas recusas diferentes caem aqui, e a mensagem cobre as duas sem
            mentir para nenhuma: (a) conta de outro tenant tentando abrir esta
            loja; (b) conta cujo papel não alcança o painel. O texto evita
            afirmar qual é o caso porque o cliente não sabe — e não deve saber.
          */}
        </p>
        <div className="space-y-2 pt-2">
          <Button asChild className="w-full">
            <Link to="/">
              <Home className="mr-2 h-4 w-4" aria-hidden="true" />
              Ir para o site
            </Link>
          </Button>
          <Button variant="outline" className="w-full" onClick={() => void sair()}>
            {saindo ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                Saindo…
              </>
            ) : (
              <>
                <LogOut className="mr-2 h-4 w-4" aria-hidden="true" />
                Sair desta conta
              </>
            )}
          </Button>
          <Button asChild variant="ghost" className="w-full">
            <Link to="/login">Entrar com outra conta</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
