/**
 * Ligar o aplicativo autenticador na própria conta. Serve a quem escolhe o aplicativo no perfil, a quem troca o código por
 * e-mail por ele, e a quem vai receber o papel super_admin, concedido só a conta com o fator já verificado (R64-A).
 */
import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, ShieldCheck } from "lucide-react";
import { MfaGate } from "@/components/auth/mfa-gate";
import { CodigosDeRecuperacao } from "@/components/conta/codigos-de-recuperacao";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuth } from "@/hooks/use-auth";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { temEmailVerdadeiro } from "@/lib/conta/email-verdadeiro";
import { desligarCodigoPorEmail, meuSegundoFator } from "@/lib/conta/segundo-fator.functions";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/_authenticated/conta/segundo-fator")({
  // a sessão e os fatores só existem no navegador
  ssr: false,
  head: () => privatePageMeta("Segundo fator | Brizu"),
  component: LigarAplicativo,
});

function LigarAplicativo() {
  const { user } = useAuth();
  if (!user) return null;
  if (temEmailVerdadeiro(user)) {
    return (
      <MfaGate>
        <SegundoFatorLigado />
      </MfaGate>
    );
  }
  // sem e-mail, quem perde o aparelho não tem por onde voltar
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md space-y-5 p-6 sm:p-8">
        <h1 className="text-xl font-bold">Primeiro, coloque um e-mail na conta</h1>
        <p className="text-sm text-muted-foreground">
          O segundo fator precisa de um e-mail confirmado: é por ele que você volta a entrar se
          perder o aparelho.
        </p>
        <Button asChild className="min-h-11 w-full">
          <Link to="/app/perfil">Colocar o e-mail</Link>
        </Button>
      </Card>
    </div>
  );
}

function SegundoFatorLigado() {
  const ver = useServerFn(meuSegundoFator);
  const desligarEmail = useServerFn(desligarCodigoPorEmail);
  const [restantes, setRestantes] = useState<number | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setErro(null);
    try {
      const atual = await ver();
      // trocou pelo aplicativo: o código por e-mail sai só agora, com o aplicativo já conferido
      if (atual.fator === "email") {
        const r = await desligarEmail();
        if (!r.ok) return setErro(r.mensagem);
      }
      setRestantes(atual.codigosRestantes);
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, "Não foi possível agora. Tente de novo."));
    }
  }, [ver, desligarEmail]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md space-y-5 p-6 sm:p-8">
        <div>
          <ShieldCheck className="h-9 w-9 text-gold-ink" aria-hidden="true" />
          <h1 className="mt-3 text-xl font-bold">Segundo fator ligado</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            O Brizu vai pedir o código do aplicativo em toda entrada. Se outra pessoa pediu para
            você ativar, avise que está pronto.
          </p>
        </div>
        {erro ? (
          <div role="alert" className="space-y-2">
            <p className="text-sm text-destructive">{erro}</p>
            <Button variant="outline" className="min-h-11" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          </div>
        ) : restantes === null ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Carregando…
          </p>
        ) : (
          <CodigosDeRecuperacao restantes={restantes} onMudou={() => void carregar()} />
        )}
        <Button asChild variant="ghost" className="min-h-11 w-full">
          <Link to="/escolher-contexto">Continuar</Link>
        </Button>
      </Card>
    </div>
  );
}
