import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { Clock3, MapPin, Scissors, ShieldCheck, Users } from "lucide-react";
import { EscolhaDeRamos } from "@/components/shop/escolha-de-ramos";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import {
  claimPreRegistration,
  type PublicPreRegistration,
} from "@/lib/plataforma/pre-registration.server";
import { mensagemDeAtivacao, type MensagemDeAtivacao } from "@/lib/loja/mensagem-de-ativacao";
import type { RamoId } from "@/lib/loja/ramos";
import { ERRO_SEM_RAMO } from "@/lib/loja/ramos-escolhidos";

type ViewState =
  | { kind: "loading" }
  | { kind: "error"; erro: MensagemDeAtivacao }
  | { kind: "ready"; business: PublicPreRegistration; expiresAt: string; authenticated: boolean }
  | { kind: "verification"; business: PublicPreRegistration };

export const Route = createFileRoute("/ativar/$token")({
  component: ActivationPage,
  head: () => ({
    meta: [
      { title: "Reivindique seu negócio · Brizu" },
      { name: "robots", content: "noindex,nofollow,noarchive" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
});

function ActivationPage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const claim = useServerFn(claimPreRegistration);
  const [state, setState] = useState<ViewState>({ kind: "loading" });
  const [submitting, setSubmitting] = useState(false);
  const [ramos, setRamos] = useState<RamoId[]>([]);
  const [faltaRamo, setFaltaRamo] = useState(false);
  // muda a cada "Tentar de novo": refaz a validação do convite
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch(`/api/public/pre-registration/${encodeURIComponent(token)}`, {
        cache: "no-store",
      }).then(async (response) => ({ response, body: await response.json() })),
      supabase.auth.getSession(),
    ])
      .then(([invite, session]) => {
        if (cancelled) return;
        if (!invite.response.ok || !invite.body?.ok) {
          setState({ kind: "error", erro: mensagemDeAtivacao(invite.body?.error) });
          return;
        }
        setState({
          kind: "ready",
          business: invite.body.business,
          expiresAt: invite.body.expires_at,
          authenticated: Boolean(session.data.session),
        });
      })
      .catch(
        () =>
          !cancelled &&
          setState({
            kind: "error",
            erro: {
              texto:
                "Não foi possível validar o convite agora. Confira sua conexão e tente de novo.",
              tentarDeNovo: true,
            },
          }),
      );
    return () => {
      cancelled = true;
    };
  }, [token, tentativa]);

  async function continueClaim() {
    if (state.kind !== "ready") return;
    if (!state.authenticated) {
      navigate({ to: "/login", search: { redirect: `/ativar/${token}` } });
      return;
    }
    setFaltaRamo(ramos.length === 0);
    if (ramos.length === 0) return;
    setSubmitting(true);
    try {
      const result = await claim({ data: { token, ramos } });
      if (result.ok && result.shop_id) {
        navigate({ to: "/escolher-contexto" });
      } else if (result.error === "ramo_required") {
        setFaltaRamo(true);
      } else if (result.error === "ownership_verification_required") {
        setState({ kind: "verification", business: state.business });
      } else {
        setState({ kind: "error", erro: mensagemDeAtivacao(result.error) });
      }
    } catch (error) {
      setState({
        kind: "error",
        erro: mensagemDeAtivacao(error instanceof Error ? error.message : null),
      });
    } finally {
      setSubmitting(false);
    }
  }

  if (state.kind === "loading")
    return <main className="min-h-screen grid place-items-center p-6">Validando convite…</main>;
  if (state.kind === "error")
    return (
      <main className="min-h-screen grid place-items-center p-6">
        <Card className="max-w-md p-6 text-center">
          <h1 className="text-xl font-semibold">Convite indisponível</h1>
          <p role="alert" className="mt-2 text-sm text-muted-foreground">
            {state.erro.texto}
          </p>
          {state.erro.tentarDeNovo && (
            <Button
              className="mt-4"
              variant="outline"
              onClick={() => {
                setState({ kind: "loading" });
                setTentativa((n) => n + 1);
              }}
            >
              Tentar de novo
            </Button>
          )}
          {state.erro.irParaMinhaConta && (
            <Button
              className="mt-4"
              variant="outline"
              onClick={() => navigate({ to: "/escolher-contexto" })}
            >
              Ir para minha conta
            </Button>
          )}
        </Card>
      </main>
    );
  if (state.kind === "verification")
    return (
      <main className="min-h-screen grid place-items-center p-6 bg-muted/30">
        <Card className="max-w-lg p-6 text-center">
          <ShieldCheck className="mx-auto size-10 text-primary" />
          <h1 className="mt-3 text-2xl font-bold">Vamos confirmar que o negócio é seu</h1>
          <p className="mt-2 text-muted-foreground">
            Por segurança, o link sozinho não transfere a propriedade de {state.business.name}. A
            equipe do Brizu concluirá a validação sem alterar seus dados.
          </p>
        </Card>
      </main>
    );

  const business = state.business;
  const services = business.services.slice(0, 6);
  const professionals = business.professionals.slice(0, 6);
  return (
    <main className="min-h-screen bg-muted/30 px-4 py-8 sm:py-12">
      <div className="mx-auto max-w-3xl space-y-5">
        <Card className="overflow-hidden">
          <div className="bg-primary px-6 py-8 text-primary-foreground">
            <p className="text-sm font-medium opacity-85">Já deixamos seu negócio preparado.</p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight">{business.name}</h1>
            <p className="mt-3 max-w-xl text-sm opacity-90">
              Reivindique com segurança, revise tudo e publique somente quando os dados estiverem
              corretos.
            </p>
          </div>
          <div className="space-y-5 p-5 sm:p-6">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex gap-3 rounded-lg border p-3">
                <MapPin className="mt-0.5 size-5 shrink-0 text-primary" />
                <div>
                  <p className="text-xs text-muted-foreground">Localização</p>
                  <p className="text-sm font-medium">
                    {business.address ||
                      [business.city, business.state].filter(Boolean).join("/") ||
                      "A revisar"}
                  </p>
                </div>
              </div>
              <div className="flex gap-3 rounded-lg border p-3">
                <Clock3 className="mt-0.5 size-5 shrink-0 text-primary" />
                <div>
                  <p className="text-xs text-muted-foreground">Validade do convite</p>
                  <p className="text-sm font-medium">
                    {new Date(state.expiresAt).toLocaleDateString("pt-BR")}
                  </p>
                </div>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <section className="rounded-lg border p-4">
                <div className="mb-3 flex items-center gap-2 font-semibold">
                  <Scissors className="size-4" />
                  Serviços encontrados
                </div>
                <ul className="space-y-2 text-sm">
                  {services.map((service, index) => (
                    <li key={`${service.nome}-${index}`} className="flex justify-between gap-2">
                      <span>{service.nome || "Serviço a revisar"}</span>
                      <span className="text-muted-foreground">
                        {service.valor_exibicao ? `R$ ${service.valor_exibicao}` : "Revisar"}
                      </span>
                    </li>
                  ))}
                </ul>
                {business.services.length > services.length && (
                  <p className="mt-3 text-xs text-muted-foreground">
                    + {business.services.length - services.length} serviços
                  </p>
                )}
              </section>
              <section className="rounded-lg border p-4">
                <div className="mb-3 flex items-center gap-2 font-semibold">
                  <Users className="size-4" />
                  Equipe encontrada
                </div>
                <ul className="space-y-2 text-sm">
                  {professionals.map((professional, index) => (
                    <li key={`${professional.nome}-${index}`}>
                      {professional.nome || "Profissional a revisar"}
                    </li>
                  ))}
                </ul>
                {professionals.length === 0 && (
                  <p className="text-sm text-muted-foreground">Nenhum profissional importado.</p>
                )}
              </section>
            </div>
            <div className="rounded-lg bg-muted p-4 text-sm">
              <div className="flex gap-2 font-medium">
                <ShieldCheck className="size-5 text-primary" />
                Seus dados não serão publicados automaticamente.
              </div>
              <p className="mt-1 text-muted-foreground">
                Depois da confirmação de propriedade, você poderá editar ou remover nome, fotos,
                telefone, horários, serviços e profissionais antes da publicação.
              </p>
            </div>
            {state.authenticated && (
              <EscolhaDeRamos
                legenda="Qual é o ramo do negócio?"
                ramos={ramos}
                aoMudar={(novos) => {
                  setRamos(novos);
                  setFaltaRamo(false);
                }}
                erro={faltaRamo ? ERRO_SEM_RAMO : null}
                desligado={submitting}
              />
            )}
            <Button className="h-12 w-full text-base" onClick={continueClaim} disabled={submitting}>
              {submitting
                ? "Validando segurança…"
                : state.authenticated
                  ? "Reivindicar meu negócio"
                  : "Entrar ou criar conta para reivindicar"}
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              O link não cria usuários nem transfere propriedade sem autenticação e verificação
              adicional.
            </p>
          </div>
        </Card>
      </div>
    </main>
  );
}
