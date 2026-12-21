import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { MapPin, Phone, Store } from "lucide-react";
import { toast } from "sonner";
import {
  claimShopAsAuthedUser,
  inspectShopClaimInvite,
  redeemShopClaimInvite,
} from "@/lib/loja/shop-claim.functions";
import { supabase } from "@/integrations/supabase/client";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

type InspectShop = {
  id?: string;
  name?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  slug?: string | null;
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
    case "invite_not_found":
      return "Não encontramos este convite.";
    case "email_exists_sign_in_required":
      return "Já existe uma conta com este e-mail. Faça login com sua senha atual e abra novamente este link para concluir a reivindicação.";
    default:
      return "Convite inválido ou indisponível.";
  }
}

function ClaimPage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const inspectFn = useServerFn(inspectShopClaimInvite);
  const redeemFn = useServerFn(redeemShopClaimInvite);
  const claimAuthedFn = useServerFn(claimShopAsAuthedUser);

  const [state, setState] = useState<{
    loading: boolean;
    ok?: boolean;
    error?: string;
    shop?: InspectShop;
  }>({ loading: true });

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    inspectFn({ data: { token } })
      .then((r) => {
        if (r.ok) setState({ loading: false, ok: true, shop: r.shop });
        else setState({ loading: false, ok: false, error: r.error });
      })
      .catch((e: Error) => setState({ loading: false, ok: false, error: e.message }));
  }, [inspectFn, token]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!accepted) {
      toast.error("Você precisa aceitar os Termos e a Política de Privacidade.");
      return;
    }
    if (password !== confirm) {
      toast.error("As senhas não conferem.");
      return;
    }
    if (password.length < 8) {
      toast.error("A senha deve ter ao menos 8 caracteres.");
      return;
    }
    if (fullName.trim().length < 2) {
      toast.error("Informe seu nome completo.");
      return;
    }

    setSubmitting(true);
    try {
      // If the visitor is already logged in with the invited email, claim via
      // the authenticated path — never reset the password of an existing user
      // from this public form.
      const { data: session } = await supabase.auth.getSession();
      const sessionEmail = session.session?.user.email?.toLowerCase();
      if (sessionEmail && sessionEmail === email.trim().toLowerCase()) {
        await claimAuthedFn({ data: { token } });
        toast.success("Negócio reivindicado com sucesso!");
        navigate({ to: "/escolher-contexto" });
        return;
      }

      const r = await redeemFn({
        data: { token, email: email.trim(), password, full_name: fullName.trim() },
      });
      toast.success("Negócio reivindicado com sucesso!");
      await supabase.auth.signInWithPassword({ email: r.email, password });
      navigate({ to: "/escolher-contexto" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      toast.error(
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
          <h1 className="text-xl font-bold mb-2">Convite inválido</h1>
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

        <form className="space-y-4" onSubmit={onSubmit} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="fn">Nome do proprietário</Label>
            <Input
              id="fn"
              autoComplete="name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="em">E-mail</Label>
            <Input
              id="em"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pw">Senha</Label>
              <Input
                id="pw"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pw2">Confirmar senha</Label>
              <Input
                id="pw2"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </div>
          </div>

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
                href="/termos"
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

          <Button type="submit" disabled={submitting || !accepted} className="w-full">
            {submitting ? "Reivindicando…" : "Reivindicar e criar conta"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
