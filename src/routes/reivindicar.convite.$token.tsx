import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { EscolhaDeRamos } from "@/components/shop/escolha-de-ramos";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { MapPin, Phone, Store } from "lucide-react";
import { toast } from "sonner";
import { claimShopAsAuthedUser, inspectShopClaimInvite } from "@/lib/loja/shop-claim.functions";
import { ramosDaEmpresa, type RamoId } from "@/lib/loja/ramos";
import { ERRO_SEM_RAMO } from "@/lib/loja/ramos-escolhidos";
import { supabase } from "@/integrations/supabase/client";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { aceitarTermos, lerMeusTermos } from "@/lib/conta/aceite-dos-termos";
import { logoutWithLocalCleanup } from "@/lib/conta/logout";
import { logger } from "@/lib/infra/logger";
import { setActiveContextKey } from "@/lib/loja/active-context";
import {
  CONTINUAR_CONVITE,
  esquecerConvite,
  guardarConvite,
  tokenDoConvite,
} from "@/lib/loja/convite-guardado";

type InspectShop = {
  id?: string;
  name?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  slug?: string | null;
  ramos?: string[] | null;
} | null;

export const Route = createFileRoute("/reivindicar/convite/$token")({
  component: ClaimPage,
  head: () => privatePageMeta("Reivindicar perfil · Brizu"),
});

function errorMessage(code: string | undefined) {
  switch (code) {
    case "invite_expired":
      return "Este convite expirou. Solicite um novo link à equipe do Brizu.";
    case "invite_inactive":
      return "Este convite já foi utilizado ou revogado.";
    case "already_claimed":
      return "Este negócio já foi reivindicado por outro proprietário.";
    case "abrir_de_novo":
      return "Para continuar, abra de novo o link do convite que você recebeu. Ele continua valendo, neste ou em outro aparelho.";
    case "ramo_required":
      return ERRO_SEM_RAMO;
    case "invite_not_found":
      return "Não encontramos este convite.";
    case "email_not_confirmed":
      return "Esta conta não tem e-mail confirmado. Abra a mensagem que enviamos e volte a este convite, ou use outra conta. Ele continua valendo.";
    default:
      return "Convite inválido ou indisponível.";
  }
}

function ClaimPage() {
  const { token: daUrl } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const inspectFn = useServerFn(inspectShopClaimInvite);
  const claimAuthedFn = useServerFn(claimShopAsAuthedUser);

  const [state, setState] = useState<{
    loading: boolean;
    ok?: boolean;
    error?: string;
    shop?: InspectShop;
    /** com qual conta a loja vai ficar; null = sem sessão */
    conta?: { email: string | null } | null;
  }>({ loading: true });

  const [token, setToken] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [ramos, setRamos] = useState<RamoId[]>([]);
  /** a versão do link; null = não lida, e aí o aceite fica para a primeira tela logada */
  const [versaoDosTermos, setVersaoDosTermos] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let cancelado = false;
    const token = tokenDoConvite("posse", daUrl);
    setToken(token);
    // e-mail confirmado em outro navegador: aqui não há convite guardado, e o link original resolve
    if (!token) {
      setState({ loading: false, ok: false, error: "abrir_de_novo" });
      return;
    }
    // sessão ilegível vale como sem sessão: o convite continua abrindo, e a pessoa entra pelo login
    const lerSessao = async () => {
      try {
        return (await supabase.auth.getSession()).data.session;
      } catch {
        return null;
      }
    };
    Promise.all([inspectFn({ data: { token } }), lerSessao()])
      .then(([r, sessao]) => {
        if (cancelado) return;
        const user = sessao?.user;
        if (r.ok) {
          setRamos(ramosDaEmpresa(r.shop?.ramos).map((x) => x.id));
          setState({
            loading: false,
            ok: true,
            shop: r.shop,
            conta: user ? { email: user.email ?? null } : null,
          });
        } else {
          // convite que não vale mais não fica guardado
          esquecerConvite("posse");
          setState({ loading: false, ok: false, error: r.error });
        }
      })
      .catch((e: Error) => {
        if (!cancelado) setState({ loading: false, ok: false, error: e.message });
      });
    return () => {
      cancelado = true;
    };
  }, [inspectFn, daUrl]);

  const comConta = Boolean(state.conta);
  useEffect(() => {
    if (!comConta) return;
    let cancelado = false;
    lerMeusTermos()
      .then((t) => !cancelado && setVersaoDosTermos(t?.versao ?? null))
      .catch((falha: unknown) => logger.warn("[termos] versão não lida", falha));
    return () => {
      cancelado = true;
    };
  }, [comConta]);

  // a conta nasce no cadastro normal, que confirma o e-mail e devolve a pessoa a este convite
  function irParaLogin(cadastro: boolean) {
    if (token) guardarConvite("posse", token);
    navigate({
      to: "/login",
      search: {
        redirect: `/reivindicar/convite/${CONTINUAR_CONVITE}`,
        cadastro: cadastro || undefined,
        motivo: undefined,
      },
    });
  }

  async function usarOutraConta() {
    setSubmitting(true);
    setErro(null);
    try {
      let recusa: unknown = null;
      await logoutWithLocalCleanup({
        signOut: async () => {
          const saida = await supabase.auth
            .signOut({ scope: "local" })
            .catch((error: unknown) => ({ error }));
          recusa = saida.error;
          return saida;
        },
        clearLocalState: () => {
          setActiveContextKey(null);
          queryClient.clear();
        },
      });
      if (recusa) throw recusa;
      // sair apagou o convite deste aparelho; a pessoa pediu para seguir com ele em outra conta
      irParaLogin(false);
    } catch (err) {
      setErro(mensagemDeErroParaTela(err, "Não foi possível sair desta conta. Tente de novo."));
    } finally {
      setSubmitting(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!accepted || !token) return;
    if (ramos.length === 0) {
      setErro(ERRO_SEM_RAMO);
      return;
    }
    setSubmitting(true);
    setErro(null);
    try {
      const { shop_id: loja } = await claimAuthedFn({ data: { token, ramos } });
      // o negócio já é da pessoa: se o aceite não gravar, a primeira tela logada pede de novo
      if (versaoDosTermos)
        await aceitarTermos(versaoDosTermos, "posse", [loja]).catch((falha: unknown) =>
          logger.warn("[termos] aceite da posse não gravado", falha),
        );
      esquecerConvite("posse");
      toast.success("Negócio reivindicado com sucesso!");
      navigate({ to: "/escolher-contexto" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (["already_claimed", "invite_inactive", "invite_expired"].includes(msg))
        esquecerConvite("posse");
      setErro(
        errorMessage(msg) === "Convite inválido ou indisponível."
          ? mensagemDeErroParaTela(err, "Falha ao reivindicar. Tente de novo.")
          : errorMessage(msg),
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (state.loading) {
    return <div className="p-8 text-center text-muted-foreground">Validando convite…</div>;
  }
  if (!state.ok) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <Card className="p-6 max-w-md text-center">
          <h1 className="text-xl font-bold mb-2">
            {state.error === "abrir_de_novo" ? "Falta um passo" : "Convite inválido"}
          </h1>
          <p className="text-muted-foreground text-sm">{errorMessage(state.error)}</p>
        </Card>
      </div>
    );
  }

  const shop = state.shop;
  const locale = [shop?.city, shop?.state].filter(Boolean).join("/");
  const contact = shop?.whatsapp || shop?.phone;

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-muted/30">
      <Card className="p-6 max-w-lg w-full">
        <div className="mb-5">
          <div className="flex items-start gap-3 mb-3">
            <div className="size-10 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
              <Store className="size-5 text-primary" />
            </div>
            <div>
              <h1 className="text-2xl font-bold leading-tight">{shop?.name ?? "Seu negócio"}</h1>
              <p className="text-sm text-muted-foreground">Reivindique sua conta de proprietário</p>
            </div>
          </div>

          <div className="space-y-1 text-sm text-muted-foreground border rounded-md p-3 bg-background">
            {shop?.address && (
              <div className="flex items-center gap-2">
                <MapPin className="size-4 shrink-0" />
                <span>
                  {shop.address}
                  {locale ? ` — ${locale}` : ""}
                </span>
              </div>
            )}
            {!shop?.address && locale && (
              <div className="flex items-center gap-2">
                <MapPin className="size-4 shrink-0" />
                <span>{locale}</span>
              </div>
            )}
            {contact && (
              <div className="flex items-center gap-2">
                <Phone className="size-4 shrink-0" />
                <span>{contact}</span>
              </div>
            )}
          </div>
        </div>

        {state.conta ? (
          <form className="space-y-4" onSubmit={onSubmit}>
            <p className="text-sm">
              O negócio vai ficar com a conta em que você está agora
              {state.conta.email ? (
                <>
                  : <strong className="break-all">{state.conta.email}</strong>
                </>
              ) : null}
              .
            </p>

            <EscolhaDeRamos
              legenda="Confira o ramo do negócio"
              ajuda="Quem cadastrou marcou por você. Troque se não for o seu; o primeiro marcado é o principal."
              ramos={ramos}
              aoMudar={(novos) => {
                setRamos(novos);
                setErro(null);
              }}
              desligado={submitting}
            />

            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={accepted}
                onCheckedChange={(v) => setAccepted(v === true)}
                className="mt-0.5"
                aria-label="Aceitar termos"
              />
              <span className="text-muted-foreground">
                Li e aceito os{" "}
                <a
                  className="underline text-foreground"
                  href={versaoDosTermos ? `/termos?versao=${versaoDosTermos}` : "/termos"}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Termos de Uso
                </a>{" "}
                e a{" "}
                <a
                  className="underline text-foreground"
                  href="/politica"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Política de Privacidade
                </a>
                .
              </span>
            </label>

            {erro && (
              <p role="alert" className="text-sm text-destructive">
                {erro}
              </p>
            )}

            <Button type="submit" disabled={submitting || !accepted} className="w-full">
              {submitting ? "Reivindicando…" : "Reivindicar meu negócio"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={submitting}
              className="w-full"
              onClick={usarOutraConta}
            >
              Usar outra conta
            </Button>
          </form>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Para receber o negócio, entre na sua conta ou crie uma. Se criar agora, vamos enviar
              um e-mail de confirmação: ao abrir o link dele, você volta para este convite.
            </p>
            <Button className="w-full" onClick={() => irParaLogin(true)}>
              Criar conta
            </Button>
            <Button variant="outline" className="w-full" onClick={() => irParaLogin(false)}>
              Já tenho conta
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
