import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { CheckCircle2, ShieldCheck } from "lucide-react";
import { EscolhaDeRamos } from "@/components/shop/escolha-de-ramos";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { VitrineCabecalho, VitrineRodape } from "@/components/vitrine/vitrine-isolada";
import { useAuth } from "@/hooks/use-auth";
import { getBarberClaimProfile, requestBarberProfileClaim } from "@/lib/loja/barber-catalog.server";
import type { RamoId } from "@/lib/loja/ramos";
import { ERRO_SEM_RAMO } from "@/lib/loja/ramos-escolhidos";

export const Route = createFileRoute("/reivindicar/$slug")({
  loader: async ({ params }) => {
    const profile = await getBarberClaimProfile({ data: { slug: params.slug } });
    if (!profile || profile.claim_state !== "UNCLAIMED" || !profile.pre_registration_id)
      throw notFound();
    return profile;
  },
  head: ({ loaderData }) => ({
    meta: [
      { title: `Reivindicar ${loaderData?.name ?? "perfil"} | Brizu` },
      { name: "robots", content: "noindex,nofollow,noarchive" },
      { name: "referrer", content: "same-origin" },
    ],
  }),
  component: ClaimProfilePage,
  // quem chega aqui veio do botão "Reivindicar" da página da loja (R086): nada do diretório
  notFoundComponent: () => (
    <div className="flex min-h-screen flex-col bg-muted/20">
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-16 pt-10 lg:pt-14">
        <h1 className="font-display text-3xl font-black uppercase tracking-tight">
          Perfil indisponível para reivindicação
        </h1>
        <p className="mt-3 text-muted-foreground">
          Este perfil não existe, já foi reivindicado ou não aceita pedidos agora. Se você é o dono,
          confira o link com quem o enviou.
        </p>
      </main>
      <VitrineRodape />
    </div>
  ),
});

function ClaimProfilePage() {
  const profile = Route.useLoaderData();
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const requestClaim = useServerFn(requestBarberProfileClaim);
  const [message, setMessage] = useState("");
  const [ramos, setRamos] = useState<RamoId[]>([]);
  const [erroDoRamo, setErroDoRamo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!profile.pre_registration_id) return;
    if (!user) {
      navigate({ to: "/login", search: { redirect: `/reivindicar/${profile.slug}` } });
      return;
    }
    if (ramos.length === 0) {
      setErroDoRamo(ERRO_SEM_RAMO);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await requestClaim({
        data: {
          preRegistrationId: profile.pre_registration_id,
          message: message || undefined,
          ramos,
        },
      });
      setSubmitted(true);
    } catch {
      setError(
        "Não foi possível registrar a solicitação agora. Tente novamente em alguns minutos.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-muted/20">
      {/* vitrine isolada (R086): só a identidade da loja; o nome volta à página dela quando publicada */}
      <VitrineCabecalho
        loja={{ nome: profile.name, href: profile.published ? `/${profile.slug}` : null }}
      />
      <main className="mx-auto grid w-full max-w-5xl flex-1 gap-8 px-4 pb-16 pt-10 lg:grid-cols-[1fr_420px] lg:pt-14">
        <section>
          <ShieldCheck className="h-10 w-10 text-gold-ink" aria-hidden="true" />
          <h1 className="mt-5 font-display text-4xl font-black uppercase tracking-tighter sm:text-5xl">
            Reivindicar {profile.name}
          </h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-muted-foreground">
            A reivindicação não cria nem transfere uma conta automaticamente. Primeiro confirmamos a
            sua identidade e a relação com o estabelecimento; só depois o perfil é promovido para um
            estabelecimento real no sistema, mantendo o mesmo endereço público.
          </p>
          <ol className="mt-8 space-y-4 text-sm">
            {[
              "Entre com sua conta Brizu.",
              "Envie a solicitação de propriedade.",
              "A equipe valida a propriedade com evidências apropriadas.",
              "Após a aprovação, o estabelecimento aparece na sua conta: entre de novo para revisar os dados.",
            ].map((step, index) => (
              <li key={step} className="flex gap-3">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-gold font-bold text-gold-foreground">
                  {index + 1}
                </span>
                <span className="pt-1">{step}</span>
              </li>
            ))}
          </ol>
          {/* G4: a remoção fica ao lado da reivindicação também aqui, não só no
              cartão; /remover só atende perfil publicado e não reivindicado */}
          {profile.published ? (
            <p className="mt-8 text-sm text-muted-foreground">
              Não é o dono e não quer que este estabelecimento apareça no Brizu?{" "}
              <a
                className="underline hover:text-foreground any-pointer-coarse:py-3"
                href={`/remover/${profile.slug}`}
              >
                Remover este estabelecimento
              </a>
            </p>
          ) : null}
        </section>

        <Card className="self-start p-6 shadow-none">
          {submitted ? (
            <div className="py-8 text-center" role="status">
              <CheckCircle2
                className="mx-auto h-12 w-12 text-status-sucesso-fg"
                aria-hidden="true"
              />
              <h2 className="mt-4 text-xl font-bold">Solicitação recebida</h2>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                A equipe do Brizu fará a verificação antes de qualquer promoção para tenant ou
                ativação de agendamento.
              </p>
              {profile.published ? (
                <Button asChild variant="outline" className="mt-6">
                  <a href={`/${profile.slug}`}>Voltar ao perfil</a>
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              <h2 className="text-xl font-bold">Solicitação de propriedade</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                {loading
                  ? "Verificando sua sessão…"
                  : user
                    ? `Conectado como ${user.email ?? "usuário autenticado"}.`
                    : "Você entrará na sua conta antes de enviar."}
              </p>
              <div className="mt-6">
                <EscolhaDeRamos
                  legenda="Qual é o ramo do estabelecimento?"
                  ramos={ramos}
                  aoMudar={(novos) => {
                    setRamos(novos);
                    setErroDoRamo(null);
                  }}
                  erro={erroDoRamo}
                  colunas="grid-cols-1"
                />
              </div>
              <label htmlFor="claim-message" className="mt-6 block text-sm font-medium">
                Como podemos confirmar sua relação com o estabelecimento? (opcional)
              </label>
              <textarea
                id="claim-message"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                maxLength={1000}
                rows={5}
                className="mt-2 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
              {error ? (
                <p className="mt-3 text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
              <Button
                type="button"
                onClick={submit}
                disabled={loading || submitting}
                className="mt-5 w-full bg-gold text-gold-foreground hover:bg-gold/90"
              >
                {submitting ? "Enviando…" : user ? "Enviar solicitação" : "Entrar para continuar"}
              </Button>
              <p className="mt-4 text-xs leading-5 text-muted-foreground">
                Nenhum convite, e-mail ou WhatsApp é enviado por esta etapa.
              </p>
            </>
          )}
        </Card>
      </main>
      <VitrineRodape />
    </div>
  );
}
