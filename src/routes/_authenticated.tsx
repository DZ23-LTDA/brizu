import { createFileRoute, Outlet, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { AvisoSenhaRedefinida } from "@/components/aviso-senha-redefinida";
import { AceiteDosTermos } from "@/components/conta/aceite-dos-termos";
import { ConfirmeQueEVoce } from "@/components/conta/confirme-que-e-voce";
import { FaixaDeResgate } from "@/components/conta/faixa-de-resgate";
import { FaixaDoAparelho } from "@/components/conta/faixa-do-aparelho";
import { FaixaDaSaida } from "@/components/conta/faixa-da-saida";
import { FaixaDoNumero } from "@/components/conta/faixa-do-numero";
import { FaixaDoSuporteSobDemanda } from "@/components/conta/faixa-do-suporte-sob-demanda";
import { ID_DA_TELA, PularParaConteudo } from "@/components/pular-para-conteudo";
import { useAparelhoApresentado } from "@/hooks/use-aparelho-apresentado";
import { useUserContexts } from "@/hooks/use-contexts";
import { useRequireAuth } from "@/hooks/use-require-auth";
import { emSuporte } from "@/lib/conta/aba-do-suporte";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/_authenticated")({
  head: () => privatePageMeta("Área restrita — Brizu"),
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { user, loading } = useRequireAuth();
  const apresentado = useAparelhoApresentado(user?.id);
  const {
    contexts,
    active,
    setActive,
    loading: ctxLoading,
    erro: ctxErro,
    recarregar: recarregarContextos,
  } = useUserContexts();
  const navigate = useNavigate();

  // If the user lands on a bare root protected URL, route via Context Engine.
  useEffect(() => {
    // contextos que não carregaram inteiros: não escolhe destino por uma lista
    // que pode estar incompleta (ex.: só "Minha conta"); o aviso abaixo pede releitura
    if (loading || ctxLoading || ctxErro || !user) return;
    const path = window.location.pathname;
    if (path === "/" || path === "") {
      if (active) {
        navigate({ to: active.path, replace: true });
      } else if (contexts.length === 1) {
        setActive(contexts[0].key);
        navigate({ to: contexts[0].path, replace: true });
      } else if (contexts.length > 1) {
        navigate({ to: "/escolher-contexto", replace: true });
      }
    }
  }, [loading, ctxLoading, ctxErro, user, contexts, active, setActive, navigate]);

  if (loading || !user || !apresentado) {
    return (
      <>
        <PularParaConteudo />
        <FaixaDoSuporteSobDemanda />
        <div
          id={ID_DA_TELA}
          tabIndex={-1}
          className="min-h-screen flex items-center justify-center bg-background outline-none"
        >
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </>
    );
  }

  return (
    <>
      <PularParaConteudo />
      <FaixaDoSuporteSobDemanda />
      {/* conta desarmada pelo pré-sequestro: aviso até a pessoa fechá-lo */}
      <AvisoSenhaRedefinida userId={user.id} />
      {/* só a própria pessoa responde a estes, e o banco os recusa ao suporte (item 1.165) */}
      {!emSuporte() && (
        <>
          <FaixaDeResgate userId={user.id} />
          <FaixaDoNumero userId={user.id} />
          <FaixaDoAparelho userId={user.id} />
          <FaixaDaSaida userId={user.id} />
          <AceiteDosTermos
            userId={user.id}
            lojas={
              ctxLoading
                ? null
                : contexts
                    .filter((c) => c.role === "owner")
                    .map((c) => c.shopId)
                    // a mesma lista em outra ordem não é estabelecimento novo
                    .sort()
                    .join()
            }
          />
        </>
      )}
      {ctxErro ? (
        // o aviso fica durante a releitura, com o botão desabilitado
        <AvisoDeErro
          className="m-3"
          mensagem="Não foi possível carregar todos os seus estabelecimentos e perfis. Algumas opções podem estar faltando."
          onTentar={recarregarContextos}
          tentando={ctxLoading}
        />
      ) : null}
      <ConfirmeQueEVoce />
      <div id={ID_DA_TELA} tabIndex={-1} className="outline-none">
        <Outlet />
      </div>
    </>
  );
}
