import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { seoMeta } from "@/lib/seo";
import { sanitizeInternalRedirect } from "@/lib/safe-redirect";
import { useCallback, useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Fingerprint, Loader2, MessageCircle, Shield } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";

import { supabase } from "@/integrations/supabase/client";
import { loginSchema, type LoginInput } from "@/lib/validation";
import { buildAuthCallbackUrl, getAuthRedirectBase } from "@/lib/public-url";
import { sendWhatsAppOtp, verifyWhatsAppOtp } from "@/lib/auth-otp.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { PasswordInput } from "@/components/auth/password-input";
import { usePasskey, usePasskeySupport } from "@/hooks/use-passkey";
import { useHydrated } from "@/hooks/use-hydrated";
import { BrizuLogo, BrizuWordmark } from "@/components/ui/BrandIdentity";

const REMEMBER_KEY = "dz23.rememberEmail";

/** `cadastro=1` abre direto em "criar conta" (botão "Cadastrar meu negócio"). */
type LoginSearch = { redirect?: string; cadastro?: boolean };

/**
 * O login roda em 3 dominios diferentes. Em `adm.dz23.com.br` ele e o acesso ao
 * CONTROL PLANE dos 3 sites (Core, Barber, Beleza) -- nao pode vestir a
 * identidade de uma vertical so. Ordem do proprietario, 07/11/2026.
 */
function useEhControlPlane(): boolean {
  const [eh, setEh] = useState(false);
  useEffect(() => {
    const h = window.location.hostname;
    setEh(h === "adm.dz23.com.br" || h.startsWith("adm."));
  }, []);
  return eh;
}
/**
 * Titulo da aba.
 *
 * Era `createIsomorphicFn` com dois ramos, escolhendo por `host.startsWith("adm.")`:
 * em `adm.dz23.com.br` devolvia "DZ23 Platform — Control Plane", senao o titulo
 * do Barber.
 *
 * Isso saiu em 08/11/2026. O motivo nao foi estetico: medido, `adm.dz23.com.br`
 * servia o MESMO bundle deste app (`/assets/index-Bq_EF4Ii.js`) e a unica
 * diferenca no HTML eram 9 bytes de title/meta. Ou seja, um dominio que devia
 * ser o Admin Master da plataforma era o login do Barber com a aba renomeada —
 * e o painel master de verdade (19 telas, gate `platform_owner`) ficava
 * aninhado em `www.dz23.com.br/dashboard/administracao`, no app do Core.
 *
 * O `adm` agora tem entrada, build, container e router proprios (PR #114 do
 * dz23-ia). Este app nao serve mais outro dominio, entao o ramo condicional
 * virou codigo morto — e codigo morto que finge ser outra aplicacao e armadilha
 * para o proximo que ler.
 */
const tituloDoLogin = {
  title: "Login | Brizu — Acesse sua Conta",
  description: "Acesse sua conta Brizu para gerenciar sua agenda, equipe e clientes.",
};

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    redirect: typeof search.redirect === "string" ? search.redirect : undefined,
    cadastro:
      search.cadastro === "1" || search.cadastro === 1 || search.cadastro === true || undefined,
  }),
  /*
   * Titulo fixo: este app serve `brizu.com.br` e mais nada.
   *
   * Aqui ficava um comentario explicando que o <title> era decidido no
   * servidor lendo o Host da requisicao, para trocar a marca em
   * `adm.dz23.com.br`. Esse codigo saiu (ver `tituloDoLogin` acima), mas o
   * comentario ficou -- descrevendo uma leitura de Host que o `head` nao faz.
   * Comentario que descreve codigo inexistente engana mais do que ajuda.
   */
  head: async () => {
    return seoMeta({ ...tituloDoLogin, path: "/login", noindex: true });
  },
  component: LoginPage,
});

function LoginPage() {
  const hydrated = useHydrated();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const ehControlPlane = useEhControlPlane();
  // SEC-004: allow-list rígida — ver src/lib/safe-redirect.ts
  const safeRedirect = sanitizeInternalRedirect(search.redirect);
  const next = safeRedirect ?? "/escolher-contexto";

  const goNext = useCallback(() => {
    if (safeRedirect) window.location.href = safeRedirect;
    // Em adm.dz23.com.br o destino do dono e o painel da plataforma. Como o
    // PR #103 tirou "Plataforma (Super Admin)" do seletor de contexto, a conta
    // do dono passou a ter 1 contexto so e o seletor auto-navegava para /app.
    else if (ehControlPlane) navigate({ to: "/platform" });
    else navigate({ to: "/escolher-contexto" });
  }, [safeRedirect, navigate, ehControlPlane]);

  const [submitting, setSubmitting] = useState(false);
  const [magicSending, setMagicSending] = useState(false);
  const [remember, setRemember] = useState(true);
  const [isSignup, setIsSignup] = useState(search.cadastro === true);
  // Acompanha o link (?cadastro=1) também quando a rota não é remontada.
  useEffect(() => {
    if (search.cadastro === true) setIsSignup(true);
  }, [search.cadastro]);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [waMode, setWaMode] = useState<"hidden" | "phone" | "code">("hidden");
  const [waPhone, setWaPhone] = useState("");
  const [waCode, setWaCode] = useState("");
  const [waBusy, setWaBusy] = useState(false);

  const sendOtp = useServerFn(sendWhatsAppOtp);
  const verifyOtp = useServerFn(verifyWhatsAppOtp);
  const { supported: passkeySupported, platform: passkeyPlatform } = usePasskeySupport();
  const { signIn: passkeySignIn } = usePasskey();

  const {
    register,
    handleSubmit,
    getValues,
    setValue,
    formState: { errors },
  } = useForm<LoginInput>({ resolver: zodResolver(loginSchema) });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = window.localStorage.getItem(REMEMBER_KEY);
    if (saved) setValue("email", saved);
  }, [setValue]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    void (async () => {
      const { data } = await supabase.auth.getSession();
      if (!cancelled && data.session) goNext();
    })();
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_IN" && safeRedirect) goNext();
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [safeRedirect, goNext]);

  async function onSubmit(values: LoginInput) {
    let leaving = false;
    setSubmitting(true);
    try {
      if (isSignup) {
        const { data, error } = await supabase.auth.signUp({
          email: values.email,
          password: values.password,
          options: { emailRedirectTo: buildAuthCallbackUrl(next) },
        });
        if (error) {
          toast.error(error.message);
          return;
        }
        if (!data.session) {
          toast.success("Conta criada. Confirme seu e-mail para continuar.");
          return;
        }
        toast.success("Conta criada com sucesso!");
        // Quem clicou em "Cadastre sua barbearia" acabou de criar uma conta com
        // papéis `user, customer` — e caía em `/app`, a área do CLIENTE, sem
        // caminho nenhum para o painel. `/comecar` é a porta que faltava; quem
        // só quer agendar sai de lá para `/app` num clique. Um `redirect`
        // explícito na URL continua mandando.
        leaving = true;
        if (safeRedirect) goNext();
        else navigate({ to: "/comecar" });
        return;
      }

      const { data, error } = await supabase.auth.signInWithPassword(values);
      if (error) {
        toast.error(error.message);
        return;
      }
      if (!data?.user) {
        toast.error("Não foi possível autenticar. Confirme seus dados e tente novamente.");
        return;
      }
      if (remember) window.localStorage.setItem(REMEMBER_KEY, values.email);
      else window.localStorage.removeItem(REMEMBER_KEY);
      toast.success("Bem-vindo!");
      const { setActiveContextKey } = await import("@/lib/active-context");
      setActiveContextKey(null);
      leaving = true;
      goNext();
    } finally {
      if (!leaving) setSubmitting(false);
    }
  }

  async function handleForgotPassword() {
    const email = getValues("email");
    if (!email) {
      toast.error("Informe seu e-mail acima primeiro.");
      return;
    }
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${getAuthRedirectBase()}/reset-password`,
    });
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Instruções enviadas para seu e-mail.");
  }

  async function handleMagicLink() {
    const email = getValues("email");
    if (!email) {
      toast.error("Informe seu e-mail acima primeiro.");
      return;
    }
    setMagicSending(true);
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: buildAuthCallbackUrl(next) },
      });
      if (error) {
        toast.error(error.message);
        return;
      }
      toast.success("Link mágico enviado! Confira seu e-mail.");
    } finally {
      setMagicSending(false);
    }
  }

  async function handlePasskey() {
    let leaving = false;
    setPasskeyBusy(true);
    try {
      const res = await passkeySignIn(getValues("email") || undefined);
      if (remember && res.email) window.localStorage.setItem(REMEMBER_KEY, res.email);
      toast.success("Autenticado por biometria!");
      const { setActiveContextKey } = await import("@/lib/active-context");
      setActiveContextKey(null);
      leaving = true;
      goNext();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Falha na autenticação biométrica";
      if (!/NotAllowed|AbortError|cancel/i.test(message)) toast.error(message);
    } finally {
      if (!leaving) setPasskeyBusy(false);
    }
  }

  async function handleSendOtp() {
    if (waPhone.replace(/\D/g, "").length < 10) {
      toast.error("Informe seu WhatsApp com DDD.");
      return;
    }
    setWaBusy(true);
    try {
      const res = await sendOtp({ data: { phone: waPhone } });
      if (!res.ok) {
        toast.error(res.error ?? "Falha ao enviar código.");
        return;
      }
      setWaMode("code");
      toast.success("Código enviado pelo WhatsApp.");
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "Falha ao enviar código.");
    } finally {
      setWaBusy(false);
    }
  }

  async function handleVerifyOtp() {
    if (waCode.length !== 6) {
      toast.error("Informe o código de 6 dígitos.");
      return;
    }
    let leaving = false;
    setWaBusy(true);
    try {
      const res = await verifyOtp({ data: { phone: waPhone, code: waCode } });
      if (!res.ok || !res.access_token || !res.refresh_token) {
        toast.error(res.error ?? "Código inválido.");
        return;
      }
      const { error } = await supabase.auth.setSession({
        access_token: res.access_token,
        refresh_token: res.refresh_token,
      });
      if (error) {
        toast.error(error.message);
        return;
      }
      toast.success("Bem-vindo!");
      leaving = true;
      goNext();
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "Falha ao validar o código.");
    } finally {
      if (!leaving) setWaBusy(false);
    }
  }

  async function handleOAuth(provider: "google" | "apple") {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: buildAuthCallbackUrl(next) },
    });
    if (error) {
      toast.error(`Falha no ${provider}: ${error.message}`);
      return;
    }
    /*
     * `!data.url` NAO significa "deu certo". Significa que o SDK nao devolveu a
     * URL de redirecionamento do provedor — conta nao configurada, provedor
     * fora do ar, bloqueio de rede.
     *
     * Antes isto chamava `goNext()`, que navega para `/escolher-contexto` (ou
     * `/platform` no control plane). Efeito: o usuario era levado adiante como
     * se tivesse autenticado, caia numa rota protegida sem sessao e voltava
     * para o login sem explicacao. O defeito aparecia como "login nao funciona
     * as vezes", e a causa (provedor indisponivel) ficava escondida.
     *
     * Fail-closed: fica na tela e diz o que houve.
     */
    if (!data.url) {
      toast.error(
        `O provedor ${provider} não iniciou a autenticação. Tente novamente em instantes.`,
      );
      return;
    }
  }

  return (
    <div className="min-h-screen grid lg:grid-cols-2 bg-background">
      {ehControlPlane ? (
        <section
          aria-label="Identidade DZ23"
          className="hidden lg:flex flex-col bg-[#141B2D] p-12 text-white relative overflow-hidden"
        >
          <div className="absolute inset-0 bg-noise opacity-10" aria-hidden="true" />
          <div className="relative z-10 flex flex-col h-full">
            <div className="flex items-center gap-3">
              <Shield className="h-10 w-10 text-[#FF6B57]" />
              <div>
                <div className="font-display text-2xl font-bold leading-none">DZ23</div>
                <div className="text-[10px] font-bold uppercase tracking-[0.28em] text-[#FF6B57]">
                  Platform
                </div>
              </div>
            </div>
            <div className="mt-auto max-w-xl">
              <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#FF6B57] mb-4">
                Control Plane · Administração
              </div>
              <h1 className="text-4xl font-bold font-display tracking-[-0.04em] leading-[1.1] mb-6">
                Sua empresa num lugar só.
              </h1>
              <p className="text-lg text-white/70 leading-relaxed mb-8">
                Agenda, clientes, WhatsApp, financeiro e a Sofia para beleza, estética, bem-estar e
                cursos.
              </p>
              <div className="flex flex-wrap gap-2">
                {["Beleza", "Estética", "Bem-estar", "Cursos"].map((s) => (
                  <span
                    key={s}
                    className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-white/70"
                  >
                    {s}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>
      ) : (
        <section
          aria-label="Identidade DZ23"
          className="hidden lg:flex flex-col bg-[#141B2D] p-12 text-white relative overflow-hidden"
        >
          <div className="absolute inset-0 bg-noise opacity-10" aria-hidden="true" />
          <div className="relative z-10 flex flex-col h-full">
            <Link to="/" className="flex items-center gap-3 w-fit" aria-label="Brizu — Início">
              <BrizuLogo size={48} className="rounded-xl" />
              <BrizuWordmark size="lg" tone="dark" />
            </Link>
            <div className="mt-auto max-w-xl">
              <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#FF6B57] mb-4">
                BRIZU BY DZ23
              </div>
              <h1 className="text-5xl font-bold font-display tracking-[-0.04em] leading-[1.08] mb-6">
                Gestão profissional para negócios de beleza e bem-estar que querem crescer.
              </h1>
              <p className="text-lg text-white/70 leading-relaxed">
                Agenda, clientes, equipe e operação em uma plataforma premium criada para o dia a
                dia da sua empresa.
              </p>
            </div>
          </div>
        </section>
      )}

      <main className="flex items-center justify-center p-5 sm:p-8 lg:p-12">
        <Card className="w-full max-w-[440px] p-6 sm:p-8 border-none shadow-none bg-transparent">
          <div className="lg:hidden mb-8 flex justify-center">
            <Link to="/" aria-label="Brizu — Início">
              <BrizuLogo size={64} className="rounded-2xl" />
            </Link>
          </div>

          <h2 className="text-2xl font-bold font-display tracking-tight">
            {isSignup ? "Crie sua conta" : "Acesse sua conta"}
          </h2>
          <p className="mt-1 text-muted-foreground text-sm">
            {ehControlPlane
              ? "Acesso administrativo — DZ23 Platform"
              : isSignup
                ? "Cadastre sua empresa para começar"
                : "Entre com suas credenciais DZ23"}
          </p>

          {waMode === "phone" ? (
            <div className="mt-8 grid gap-4">
              <div className="grid gap-2">
                <Label htmlFor="wa-phone">Número do WhatsApp</Label>
                <Input
                  id="wa-phone"
                  inputMode="tel"
                  placeholder="(11) 99999-9999"
                  value={waPhone}
                  onChange={(event) => setWaPhone(event.target.value)}
                  className="h-11 bg-muted/40"
                />
              </div>
              <Button
                onClick={handleSendOtp}
                disabled={waBusy}
                className="h-11 bg-[#25D366] hover:bg-[#20bd5c] text-white font-bold"
              >
                {waBusy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                Enviar código
              </Button>
              <Button variant="ghost" onClick={() => setWaMode("hidden")}>
                Voltar
              </Button>
            </div>
          ) : waMode === "code" ? (
            <div className="mt-8 grid gap-4">
              <div className="grid gap-2">
                <Label htmlFor="wa-code">Código de 6 dígitos</Label>
                <Input
                  id="wa-code"
                  inputMode="numeric"
                  placeholder="000000"
                  value={waCode}
                  onChange={(event) => setWaCode(event.target.value.replace(/\D/g, ""))}
                  maxLength={6}
                  className="h-11 text-center text-xl tracking-[0.5em] bg-muted/40"
                />
              </div>
              <Button
                onClick={handleVerifyOtp}
                disabled={waBusy}
                className="h-11 bg-[#FF6B57] text-[#141B2D] font-bold"
              >
                {waBusy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                Verificar e acessar
              </Button>
              <Button variant="ghost" onClick={() => setWaMode("phone")}>
                Tentar outro número
              </Button>
            </div>
          ) : (
            <>
              <form
                method="post"
                onSubmit={handleSubmit(onSubmit)}
                aria-busy={!hydrated || submitting}
                className="mt-8 grid gap-4"
              >
                <div className="grid gap-2">
                  <Label htmlFor="email" className="font-medium text-sm">
                    E-mail
                  </Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="exemplo@email.com"
                    autoComplete="email"
                    disabled={!hydrated}
                    className="h-11 bg-muted/40 border-border"
                    {...register("email")}
                  />
                  {errors.email && (
                    <p className="text-xs text-destructive">{errors.email.message}</p>
                  )}
                </div>

                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-4">
                    <Label htmlFor="password" className="font-medium text-sm">
                      Senha
                    </Label>
                    <button
                      type="button"
                      onClick={handleForgotPassword}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      Esqueceu a senha?
                    </button>
                  </div>
                  <PasswordInput
                    id="password"
                    placeholder="Sua senha"
                    autoComplete={isSignup ? "new-password" : "current-password"}
                    showStrength={isSignup}
                    disabled={!hydrated}
                    className="h-11 bg-muted/40 border-border"
                    {...register("password")}
                  />
                  {errors.password && (
                    <p className="text-xs text-destructive">{errors.password.message}</p>
                  )}
                </div>

                <div className="flex items-center space-x-2 my-1">
                  <Checkbox
                    id="remember"
                    checked={remember}
                    onCheckedChange={(checked) => setRemember(checked === true)}
                  />
                  <Label htmlFor="remember" className="text-sm font-normal cursor-pointer">
                    Lembrar e-mail neste dispositivo
                  </Label>
                </div>

                <Button
                  type="submit"
                  disabled={!hydrated || submitting}
                  className="h-11 w-full bg-[#FF6B57] hover:bg-[#E2503D] text-[#141B2D] font-bold"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                  {isSignup ? "Criar conta" : "Entrar"}
                </Button>

                {!isSignup && (
                  <button
                    type="button"
                    onClick={handleMagicLink}
                    disabled={magicSending}
                    className="text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    {magicSending ? "Enviando link mágico..." : "Entrar com link mágico"}
                  </button>
                )}
              </form>

              <div className="my-6 flex items-center gap-3">
                <div className="h-px flex-1 bg-border" />
                <span className="text-xs font-medium tracking-wider text-muted-foreground">
                  OU CONTINUE COM
                </span>
                <div className="h-px flex-1 bg-border" />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => setWaMode("phone")}
                >
                  <MessageCircle className="h-4 w-4 mr-2 text-[#25D366]" />
                  WhatsApp
                </Button>
                {hydrated && passkeySupported ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11"
                    disabled={passkeyBusy}
                    onClick={handlePasskey}
                  >
                    {passkeyBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    ) : (
                      <Fingerprint className="h-4 w-4 mr-2" />
                    )}
                    {passkeyPlatform ? "Biometria" : "Passkey"}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11"
                    disabled
                    aria-disabled="true"
                  >
                    Passkey
                  </Button>
                )}
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => handleOAuth("google")}
                >
                  Google
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => handleOAuth("apple")}
                >
                  Apple
                </Button>
              </div>

              {/*
               * No control plane não existe "criar conta": o acesso é
               * atribuído por quem já é super admin. Antes esta linha dizia
               * "Não tem uma conta? Acesso restrito à administração" — convite
               * e proibição na mesma frase, e o botão levava para um cadastro
               * de barbearia. Some o convite, fica o caminho de suporte.
               */}
              <p className="text-center text-sm text-muted-foreground mt-6">
                {ehControlPlane ? (
                  <>
                    O acesso é concedido por um administrador da plataforma.{" "}
                    <button
                      type="button"
                      onClick={() => setIsSignup(false)}
                      className="inline-flex min-h-6 items-center font-bold text-foreground hover:underline"
                    >
                      Preciso de ajuda para entrar
                    </button>
                  </>
                ) : (
                  <>
                    {isSignup ? "Já tem uma conta?" : "Não tem uma conta?"}{" "}
                    <button
                      type="button"
                      onClick={() => setIsSignup((value) => !value)}
                      className="inline-flex min-h-6 items-center font-bold text-foreground hover:underline"
                    >
                      {isSignup ? "Acesse agora" : "Cadastre sua empresa"}
                    </button>
                  </>
                )}
              </p>
            </>
          )}
        </Card>
      </main>
    </div>
  );
}
