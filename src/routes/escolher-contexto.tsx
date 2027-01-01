import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { Loader2, Building2, Scissors, User, Shield, ChevronRight } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useUserContexts } from "@/hooks/use-contexts";
import type { UserContext } from "@/lib/loja/active-context";
import {
  destinoNoContexto,
  lerBuscaDoContexto,
  linkParaATelaDaLoja,
} from "@/lib/loja/link-para-a-tela";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/escolher-contexto")({
  validateSearch: lerBuscaDoContexto,
  head: () => privatePageMeta("Escolher contexto — Brizu"),
  component: ChooseContextPage,
});

function kindIcon(kind: UserContext["kind"]) {
  switch (kind) {
    case "platform":
      return <Shield className="h-5 w-5 text-primary" />;
    case "admin":
      return <Building2 className="h-5 w-5 text-primary" />;
    case "professional":
      return <Scissors className="h-5 w-5 text-primary" />;
    case "customer":
      return <User className="h-5 w-5 text-primary" />;
  }
}

function ChooseContextPage() {
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { contexts, setActive, loading, erro, recarregar } = useUserContexts();
  const { loja, tela } = Route.useSearch();
  // veio de um aviso: o estabelecimento já está escolhido. Quem não é mais da equipe dele escolhe como sempre
  const doAviso = loja
    ? ["admin", "professional"]
        .map((kind) => contexts.find((c) => c.kind === kind && c.shopId === loja))
        .find(Boolean)
    : undefined;
  // saiu da equipe (ou nunca foi): a tela diz, em vez de entrar calada pela única porta que sobrou
  const semAcesso = Boolean(loja) && !doAviso;
  // a tela é daquele estabelecimento: em outro, a pessoa entra pelo começo
  const telaLivre = loja ? undefined : tela;

  useEffect(() => {
    if (authLoading || user) return;
    navigate({
      to: "/login",
      search: tela
        ? {
            redirect: loja
              ? linkParaATelaDaLoja(loja, tela)
              : `/escolher-contexto?tela=${encodeURIComponent(tela)}`,
          }
        : {},
    });
  }, [authLoading, user, navigate, loja, tela]);

  // Single context → skip the chooser entirely.
  useEffect(() => {
    if (loading) return;
    if (doAviso) {
      setActive(doAviso.key);
      navigate({ ...destinoNoContexto(doAviso, tela), replace: true });
    } else if (contexts.length === 1 && !semAcesso) {
      const only = contexts[0];
      setActive(only.key);
      navigate({ ...destinoNoContexto(only, telaLivre), replace: true });
    }
  }, [loading, contexts, doAviso, semAcesso, tela, telaLivre, setActive, navigate]);

  function pick(ctx: UserContext) {
    setActive(ctx.key);
    navigate(destinoNoContexto(ctx, telaLivre));
  }

  if (loading || authLoading || !user || doAviso) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-lg">
        <div className="mb-6 text-center">
          <h1 className="text-2xl font-semibold">Como você quer entrar?</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Sua conta entra de mais de um jeito (por exemplo, como dona de um estabelecimento ou
            como cliente). Escolha como quer continuar.
          </p>
        </div>
        {semAcesso && erro ? (
          <AvisoDeErro
            className="mb-4"
            mensagem="Não foi possível conferir o seu acesso a este estabelecimento."
            onTentar={recarregar}
          />
        ) : semAcesso ? (
          <p role="status" className="mb-4 rounded-md border bg-muted px-4 py-3 text-sm">
            Você não tem mais acesso a este estabelecimento.
          </p>
        ) : null}
        <div className="space-y-2">
          {contexts.map((ctx) => (
            <Card
              key={ctx.key}
              className="p-4 flex items-center gap-3 hover:bg-accent cursor-pointer transition"
              onClick={() => pick(ctx)}
              role="button"
              // sem isto a opção era um <div> que só o mouse alcançava (WCAG 2.1.1): entra no Tab e
              // Enter e Espaço escolhem, como num botão de verdade
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  pick(ctx);
                }
              }}
            >
              <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
                {kindIcon(ctx.kind)}
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-medium truncate">{ctx.shopName ?? ctx.label}</p>
                <p className="text-xs text-muted-foreground truncate">{ctx.label}</p>
              </div>
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
