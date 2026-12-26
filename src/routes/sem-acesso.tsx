import { CHAVE_LEMBRAR_EMAIL } from "@/lib/comum/chaves-locais";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ShieldAlert, LogOut, Home, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { logoutWithLocalCleanup } from "@/lib/conta/logout";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";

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
 *
 * Pelo mesmo motivo, ela não depende do cliente do Supabase para aparecer: lê a
 * sessão sob demanda, depois da primeira tela. Até ler, e se a leitura falhar
 * (sem configuração, pedaço que não baixou) ou não houver sessão, a tela fala
 * como para visitante: não afirma que alguém entrou e não oferece "Sair". Com o
 * cliente estático (useAuth), a falha dele subia ao ErrorComponent da raiz e
 * trocava esta tela por "Algo deu errado".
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
  const navigate = useNavigate();
  // undefined: ainda lendo; null: sem sessão legível (visitante)
  const [sessao, setSessao] = useState<{ email: string | null } | null | undefined>(undefined);
  const [saindo, setSaindo] = useState(false);

  useEffect(() => {
    let ativo = true;
    carregarSupabase()
      .then((supabase) => supabase.auth.getSession())
      .then(({ data }) => {
        if (ativo) setSessao(data.session ? { email: data.session.user?.email ?? null } : null);
      })
      .catch(() => {
        // sem cliente: não há sessão legível, e a tela segue como para visitante
        if (ativo) setSessao(null);
      });
    return () => {
      ativo = false;
    };
  }, []);

  async function sair() {
    setSaindo(true);
    try {
      await logoutWithLocalCleanup({
        signOut: async () => (await carregarSupabase()).auth.signOut({ scope: "local" }),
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
          {sessao
            ? `Você entrou${sessao.email ? ` como ${sessao.email}` : ""}, mas essa conta não tem o papel necessário para esta parte do Brizu.`
            : "Esta parte do Brizu pede uma conta com o papel necessário. Volte ao site ou entre com uma conta que tenha acesso."}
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
          {sessao ? (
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
          ) : null}
          <Button asChild variant="ghost" className="w-full">
            <Link to="/login">{sessao ? "Entrar com outra conta" : "Entrar"}</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
