import { CHAVE_LEMBRAR_EMAIL } from "@/lib/comum/chaves-locais";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { seoMeta } from "@/lib/conteudo/seo";
import { sanitizeInternalRedirect } from "@/lib/conta/safe-redirect";
import { paginaDaLojaDoRetorno } from "@/lib/loja/vitrine-isolada";
import { useCallback, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { Session } from "@supabase/supabase-js";
import { Fingerprint, Loader2, Shield } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";

import { supabase } from "@/integrations/supabase/client";
import { cadastroNoLoginSchema, loginSchema, type LoginInput } from "@/lib/comum/validation";
import { buildAuthCallbackUrl, getAuthRedirectBase } from "@/lib/infra/public-url";
import { guardarVoltaDoLink } from "@/lib/conta/volta-do-link";
import {
  comecarContaVazia,
  confirmarEntradaPorEmail,
  sendWhatsAppOtp,
  verifyWhatsAppOtp,
} from "@/lib/conta/auth-otp.functions";
import type { Entrada } from "@/lib/conta/entrada-whatsapp.server";
import { segredoSePuder } from "@/lib/conta/reconhecer-aparelho";
import { CodigoDoEmail } from "@/components/auth/codigo-do-email";
import { TurnstileWidget, type TurnstileHandle } from "@/components/turnstile-widget";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { PasswordInput } from "@/components/auth/password-input";
import { usePasskey, usePasskeySupport } from "@/hooks/use-passkey";
import { useHydrated } from "@/hooks/use-hydrated";
import { BrizuLogo, BrizuWordmark } from "@/components/ui/BrandIdentity";
import { LogoMarca } from "@/components/logo-marca";
import { telefoneLoginBR } from "@/lib/comum/phone";
import { mensagemDeErroDeAuth } from "@/lib/conta/erro-de-autenticacao";
import {
  AVISO_DA_SENHA_NOVA,
  AVISO_DO_CADASTRO,
  AVISO_DO_LINK_DE_ACESSO,
  entradaRecusada,
  erroNaoDependeDaConta,
} from "@/lib/conta/resposta-igual";
import { contarPassoDoSite } from "@/lib/medicao/passos-do-site";
import { MENSAGEM_SENHA_VAZADA, senhaVazada } from "@/lib/conta/senha-vazada";
import { PRAZO_DA_CONFIRMACAO_MS, resultadoDoErroDeSessao } from "@/lib/conta/erro-de-sessao";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  entrouEmOutraConta,
  recusaDoLoginExterno,
  saindoParaLoginExterno,
} from "@/lib/conta/volta-do-login-externo";

const REMEMBER_KEY = CHAVE_LEMBRAR_EMAIL;

/** `cadastro=1` abre direto em "criar conta" (botão "Cadastrar meu negócio"). */
type LoginSearch = { redirect?: string; cadastro?: boolean; motivo?: "sem-conexao" };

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
 * em `adm.dz23.com.br` devolvia "Brizu — Control Plane", senao o titulo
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
    motivo: search.motivo === "sem-conexao" ? "sem-conexao" : undefined,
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
  // SEC-004: allow-list rígida — ver src/lib/conta/safe-redirect.ts
  const safeRedirect = sanitizeInternalRedirect(search.redirect);
  const lojaDoRetorno = paginaDaLojaDoRetorno(safeRedirect);
  const next = safeRedirect ?? "/escolher-contexto";

  const goNext = useCallback(() => {
    if (safeRedirect) window.location.href = safeRedirect;
    // Em adm.dz23.com.br o destino do dono e o painel da plataforma. Como o
    // PR #103 tirou "Plataforma (Super Admin)" do seletor de contexto, a conta
    // do dono passou a ter 1 contexto so e o seletor auto-navegava para /app.
    else if (ehControlPlane) navigate({ to: "/platform" });
    else navigate({ to: "/escolher-contexto" });
  }, [safeRedirect, navigate, ehControlPlane]);

  // um único caminho para "ir ao destino": com destino de volta (deep link, link
  // protegido) a sessão local não basta, o servidor confirma antes de reabrir a área
  // protegida (R101). Recém autenticado (a sessão acabou de ser emitida), falha de
  // rede ou 5xx no getUser segue ao destino sem deslogar; só sessão recusada barra.
  const navegou = useRef(false);
  // uma tentativa por vez: o SIGNED_IN e o handler do login não navegam em dobro
  const emCurso = useRef<Promise<boolean> | null>(null);
  const getUserEmVoo = useRef<ReturnType<typeof supabase.auth.getUser> | null>(null);
  type OpcoesDeSeguir = { recemAutenticado?: boolean; cancelado?: () => boolean };
  const confirmarENavegar = useCallback(
    async (opcoes?: OpcoesDeSeguir): Promise<boolean> => {
      if (safeRedirect) {
        let usuario: { user: unknown } | null = null;
        let erro: { name?: string; status?: number; code?: string } | null = null;
        // prazo finito: sem resposta do servidor conta como falha de rede, para o
        // spinner e a fila de navegação nunca ficarem presos
        let relogio: ReturnType<typeof setTimeout> | undefined;
        try {
          // restauração da sessão e SIGNED_IN dividem um getUser em voo (rede lenta).
          // Quem acabou de autenticar sempre abre o seu: a resposta atrasada de uma
          // chamada anterior ao login não pode decidir o destino
          if (opcoes?.recemAutenticado || !getUserEmVoo.current) {
            const chamada = supabase.auth.getUser();
            getUserEmVoo.current = chamada;
            void chamada
              .finally(() => {
                if (getUserEmVoo.current === chamada) getUserEmVoo.current = null;
              })
              .catch(() => undefined);
          }
          const resposta = await Promise.race([
            getUserEmVoo.current,
            new Promise<never>((_, rejeitar) => {
              relogio = setTimeout(() => rejeitar(new Error("prazo")), PRAZO_DA_CONFIRMACAO_MS);
            }),
          ]);
          usuario = resposta.data;
          erro = resposta.error;
        } catch {
          erro = { name: "AuthRetryableFetchError" };
        } finally {
          clearTimeout(relogio);
        }
        if (opcoes?.cancelado?.()) return false;
        const confirmado = !erro && Boolean(usuario?.user);
        const rede = Boolean(erro) && resultadoDoErroDeSessao(erro) === "sem-conexao";
        if (!confirmado && !(opcoes?.recemAutenticado && rede)) {
          if (opcoes?.recemAutenticado) {
            toast.error("Não foi possível confirmar sua sessão. Entre de novo.");
          }
          return false;
        }
      }
      navegou.current = true;
      goNext();
      return true;
    },
    [safeRedirect, goNext],
  );
  const seguir = useCallback(
    async (opcoes?: OpcoesDeSeguir): Promise<boolean> => {
      while (emCurso.current) await emCurso.current.catch(() => false);
      if (navegou.current) return true;
      const tentativa = confirmarENavegar(opcoes);
      emCurso.current = tentativa;
      try {
        return await tentativa;
      } finally {
        emCurso.current = null;
      }
    },
    [confirmarENavegar],
  );

  const [submitting, setSubmitting] = useState(false);
  const [recusaExterna, setRecusaExterna] = useState<string | null>(null);
  useEffect(() => setRecusaExterna(recusaDoLoginExterno(window.location)), []);
  // Turnstile ("não sou robô"): um token por envio. E-mail: o Supabase Auth
  // confere (só quando o servidor declara TURNSTILE_SUPABASE); WhatsApp: o
  // servidor do Brizu confere. Cada widget tem o seu estado.
  const [captcha, setCaptcha] = useState<string | null>(null);
  const captchaRef = useRef<TurnstileHandle>(null);
  const [waCaptcha, setWaCaptcha] = useState<string | null>(null);
  const waCaptchaRef = useRef<TurnstileHandle>(null);
  // o servidor diz se o "não sou robô" está ligado (cada widget avisa por onAtivo)
  const [captchaAtivo, setCaptchaAtivo] = useState(false);
  const [waCaptchaAtivo, setWaCaptchaAtivo] = useState(false);
  // o Supabase recusou por captcha: a tela pode estar sem o widget (configuração
  // velha ou não carregada) — reconsulta e pede de novo
  const avisarErroAuth = (error: { message: string; code?: string }) => {
    if (error.code === "captcha_failed" || /captcha/i.test(error.message)) {
      captchaRef.current?.recarregar();
      if (!captchaAtivo) {
        // o Supabase exige o captcha mas o site não está mostrando o widget:
        // configuração (TURNSTILE_SUPABASE), não culpa do visitante
        toast.error(
          "O login por e-mail está temporariamente indisponível. Entre pelo WhatsApp ou tente mais tarde.",
        );
        return;
      }
      toast.error("Confirme que você não é um robô e tente de novo.");
      return;
    }
    toast.error(mensagemDeErroDeAuth(error));
  };
  const semCaptcha = (token: string | null, ativo: boolean) => {
    if (ativo && !token) {
      toast.error("Confirme que você não é um robô e tente de novo.");
      return true;
    }
    return false;
  };
  // R19: a primeira confirmação pode esvaziar a senha de quem cadastrou em outro
  // aparelho; o aviso sai para QUALQUER credencial errada (não revela se há conta)
  const [senhaRecusada, setSenhaRecusada] = useState(false);
  // cada envio e cada edição do e-mail abrem uma "tentativa" nova: resposta
  // atrasada de uma tentativa velha não mexe no aviso
  const tentativa = useRef(0);
  const descartarAviso = useCallback(() => {
    tentativa.current += 1;
    setSenhaRecusada(false);
  }, []);
  const [magicSending, setMagicSending] = useState(false);
  const [remember, setRemember] = useState(true);
  const [isSignup, setIsSignup] = useState(search.cadastro === true);
  // Acompanha o link (?cadastro=1) também quando a rota não é remontada.
  useEffect(() => {
    if (search.cadastro === true) setIsSignup(true);
  }, [search.cadastro]);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [waMode, setWaMode] = useState<"hidden" | "phone" | "code" | "email">("hidden");
  // a conta do número tem e-mail e não conhece este aparelho
  const [porEmail, setPorEmail] = useState({ pedido: "", email: "" });
  const [waPhone, setWaPhone] = useState("");
  const [waCode, setWaCode] = useState("");
  // o aviso é da tentativa que falhou: trocar de tela o descarta
  useEffect(() => descartarAviso(), [isSignup, waMode, descartarAviso]);
  const [waBusy, setWaBusy] = useState(false);
  // quem administra tentou o código do WhatsApp: fica na tela, com o formulário de e-mail e senha
  const [avisoDoCodigo, setAvisoDoCodigo] = useState<string | null>(null);

  const sendOtp = useServerFn(sendWhatsAppOtp);
  const verifyOtp = useServerFn(verifyWhatsAppOtp);
  const confirmarPorEmail = useServerFn(confirmarEntradaPorEmail);
  const contaVazia = useServerFn(comecarContaVazia);
  const { supported: passkeySupported } = usePasskeySupport();
  const { signIn: passkeySignIn } = usePasskey();

  const {
    register,
    handleSubmit,
    getValues,
    setValue,
    formState: { errors },
  } = useForm<LoginInput>({
    resolver: zodResolver(isSignup ? cadastroNoLoginSchema : loginSchema),
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = window.localStorage.getItem(REMEMBER_KEY);
    if (saved) setValue("email", saved);
  }, [setValue]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    const cancelado = () => cancelled;
    let agendado: ReturnType<typeof setTimeout> | undefined;
    const abrir = async (sessao: Session | null) => {
      const outraConta = sessao && entrouEmOutraConta(sessao);
      if (!outraConta) return void (await seguir({ cancelado }));
      setRecusaExterna(outraConta);
      await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    };
    // sem sessão legível (cliente sem configuração, rede), a tela vale como para
    // visitante: o formulário fica, e quem tenta entrar recebe o erro do envio.
    // Sem isto, a falha do cliente subia ao ErrorComponent da raiz e trocava o
    // login por "Algo deu errado"
    void (async () => {
      let sessao: Session | null = null;
      try {
        sessao = (await supabase.auth.getSession()).data.session;
      } catch {
        return;
      }
      if (cancelled || !sessao) return;
      await abrir(sessao);
    })();
    let parar: (() => void) | undefined;
    try {
      const { data: sub } = supabase.auth.onAuthStateChange((event, sessao) => {
        // fora do callback: chamar o Auth aqui dentro pode travar o cliente (deadlock)
        if (event === "SIGNED_IN" && safeRedirect) {
          agendado = setTimeout(() => void abrir(sessao), 0);
        }
      });
      parar = () => sub.subscription.unsubscribe();
    } catch {
      /* sem cliente: não há sessão para acompanhar */
    }
    return () => {
      cancelled = true;
      clearTimeout(agendado);
      parar?.();
    };
  }, [safeRedirect, seguir]);

  async function onSubmit(values: LoginInput) {
    if (semCaptcha(captcha, captchaAtivo)) return;
    const captchaToken = captcha ?? undefined;
    let leaving = false;
    setSubmitting(true);
    descartarAviso();
    const estaTentativa = tentativa.current;
    try {
      if (isSignup) {
        if (await senhaVazada(values.password)) {
          toast.error(MENSAGEM_SENHA_VAZADA);
          return;
        }
        const { data, error } = await supabase.auth.signUp({
          email: values.email,
          password: values.password,
          options: { emailRedirectTo: buildAuthCallbackUrl(next), captchaToken },
        });
        // cadastro desligado também é dito antes de o Auth olhar o e-mail, mas só aqui: no link de acesso ele denuncia
        if (error && (error.code === "signup_disabled" || erroNaoDependeDaConta(error))) {
          avisarErroAuth(error);
          return;
        }
        if (!data.session) {
          toast.success(AVISO_DO_CADASTRO, { duration: 15_000 });
          return;
        }
        toast.success("Conta criada com sucesso!");
        // Quem clicou em "Cadastre sua barbearia" acabou de criar uma conta com
        // papéis `user, customer` — e caía em `/app`, a área do CLIENTE, sem
        // caminho nenhum para o painel. `/comecar` é a porta que faltava; quem
        // só quer agendar sai de lá para `/app` num clique. Um `redirect`
        // explícito na URL continua mandando.
        if (safeRedirect) leaving = await seguir({ recemAutenticado: true });
        else {
          leaving = true;
          navigate({ to: "/comecar" });
        }
        return;
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        ...values,
        options: { captchaToken },
      });
      if (error) {
        const recusada = entradaRecusada(error.code);
        if (recusada && estaTentativa === tentativa.current) setSenhaRecusada(true);
        avisarErroAuth(recusada ? { message: "", code: "invalid_credentials" } : error);
        return;
      }
      if (!data?.user) {
        toast.error("Não foi possível autenticar. Confirme seus dados e tente novamente.");
        return;
      }
      if (remember) window.localStorage.setItem(REMEMBER_KEY, values.email);
      else window.localStorage.removeItem(REMEMBER_KEY);
      toast.success("Bem-vindo!");
      void sugerirOutraSenha(values.password);
      const { setActiveContextKey } = await import("@/lib/loja/active-context");
      setActiveContextKey(null);
      leaving = await seguir({ recemAutenticado: true });
    } finally {
      // o token só vale uma vez: pede outro para a próxima tentativa
      if (!leaving) captchaRef.current?.reset();
      if (!leaving) setSubmitting(false);
    }
  }

  /** A senha já entrou: se ela aparece em vazamentos, só sugere a troca, sem atrasar nem barrar. */
  async function sugerirOutraSenha(senha: string) {
    if (!(await senhaVazada(senha))) return;
    toast.warning("Esta senha já apareceu em vazamentos de outros sites. Vale a pena trocar.", {
      duration: 15_000,
      action: { label: "Trocar senha", onClick: () => void navigate({ to: "/reset-password" }) },
    });
  }

  async function handleForgotPassword() {
    const email = getValues("email");
    if (!email) {
      toast.error("Informe seu e-mail acima primeiro.");
      return;
    }
    if (semCaptcha(captcha, captchaAtivo)) return;
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${getAuthRedirectBase()}/reset-password`,
        captchaToken: captcha ?? undefined,
      });
      if (error && erroNaoDependeDaConta(error)) {
        avisarErroAuth(error);
        return;
      }
      toast.success(AVISO_DA_SENHA_NOVA, { duration: 15_000 });
    } finally {
      captchaRef.current?.reset();
    }
  }

  async function handleMagicLink() {
    const email = getValues("email");
    if (!email) {
      toast.error("Informe seu e-mail acima primeiro.");
      return;
    }
    if (semCaptcha(captcha, captchaAtivo)) return;
    setMagicSending(true);
    guardarVoltaDoLink(safeRedirect);
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: buildAuthCallbackUrl(next),
          captchaToken: captcha ?? undefined,
        },
      });
      if (error && erroNaoDependeDaConta(error)) {
        avisarErroAuth(error);
        return;
      }
      toast.success(AVISO_DO_LINK_DE_ACESSO, { duration: 15_000 });
    } finally {
      captchaRef.current?.reset();
      setMagicSending(false);
    }
  }

  async function handlePasskey() {
    let leaving = false;
    setPasskeyBusy(true);
    try {
      const res = await passkeySignIn(getValues("email") || undefined);
      if (remember && res.email) window.localStorage.setItem(REMEMBER_KEY, res.email);
      toast.success("Bem-vindo!");
      const { setActiveContextKey } = await import("@/lib/loja/active-context");
      setActiveContextKey(null);
      leaving = await seguir({ recemAutenticado: true });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Não foi possível entrar";
      if (!/NotAllowed|AbortError|cancel/i.test(message))
        toast.error(mensagemDeErroParaTela(error, "Não foi possível entrar com a chave."));
    } finally {
      if (!leaving) setPasskeyBusy(false);
    }
  }

  async function handleSendOtp() {
    // mesma regra do servidor (sendWhatsAppOtp)
    if (!telefoneLoginBR(waPhone)) {
      toast.error("Informe seu WhatsApp com DDD.");
      return;
    }
    if (semCaptcha(waCaptcha, waCaptchaAtivo)) return;
    setWaBusy(true);
    try {
      const res = await sendOtp({
        data: { phone: waPhone, turnstileToken: waCaptcha ?? undefined },
      });
      if (!res.ok) {
        // recusa do "não sou robô": a tela pode estar com a configuração velha
        const codigo = "code" in res ? res.code : undefined;
        if (codigo === "CAPTCHA_REQUIRED" || codigo === "CAPTCHA_UNAVAILABLE") {
          waCaptchaRef.current?.recarregar();
        }
        toast.error(mensagemDeErroParaTela(res.error, "Falha ao enviar código."));
        return;
      }
      setWaMode("code");
      toast.success("Código enviado pelo WhatsApp.");
    } catch (error: unknown) {
      toast.error(mensagemDeErroParaTela(error, "Falha ao enviar código."));
    } finally {
      waCaptchaRef.current?.reset();
      setWaBusy(false);
    }
  }

  async function handleVerifyOtp() {
    if (waCode.length !== 6) {
      toast.error("Informe o código de 6 dígitos.");
      return;
    }
    await entrarCom(() =>
      verifyOtp({ data: { phone: waPhone, code: waCode, aparelho: segredoSePuder() } }),
    );
  }

  async function entrarCom(pedir: () => Promise<Entrada>) {
    let leaving = false;
    setWaBusy(true);
    try {
      const res = await pedir();
      if ("code" in res && res.code === "CONFIRME_O_EMAIL") {
        setWaCode("");
        setPorEmail({ pedido: res.pedido, email: res.email });
        setWaMode("email");
        return;
      }
      if ("code" in res && res.code === "CONTA_COM_PAPEL") {
        setWaCode("");
        setIsSignup(false);
        setWaMode("hidden");
        setAvisoDoCodigo(res.error);
        return;
      }
      if (!res.ok || !("access_token" in res) || !res.access_token || !res.refresh_token) {
        toast.error(mensagemDeErroParaTela("error" in res ? res.error : null, "Código inválido."));
        return;
      }
      const { error } = await supabase.auth.setSession({
        access_token: res.access_token,
        refresh_token: res.refresh_token,
      });
      if (error) {
        toast.error(mensagemDeErroDeAuth(error));
        return;
      }
      toast.success("Bem-vindo!");
      leaving = await seguir({ recemAutenticado: true });
    } catch (error: unknown) {
      toast.error(mensagemDeErroParaTela(error, "Falha ao validar o código."));
    } finally {
      if (!leaving) setWaBusy(false);
    }
  }

  // só quem veio cadastrar o negócio; o toque no formulário conta, o que foi digitado não sai daqui
  function contarCadastro() {
    if (search.cadastro && isSignup) contarPassoDoSite("cadastro");
  }

  async function handleOAuth(provider: "google" | "apple") {
    contarCadastro();
    saindoParaLoginExterno(provider);
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: buildAuthCallbackUrl(next) },
    });
    if (error) {
      toast.error(`Falha no ${provider}. ${mensagemDeErroDeAuth(error)}`);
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
          aria-label="Identidade Brizu"
          className="hidden lg:flex flex-col bg-marinho p-12 text-white relative overflow-hidden"
        >
          <div className="absolute inset-0 bg-noise opacity-10" aria-hidden="true" />
          <div className="relative z-10 flex flex-col h-full">
            <div className="flex items-center gap-3">
              <Shield className="h-10 w-10 text-gold" />
              <div>
                <div className="font-display text-2xl font-bold leading-none">Brizu</div>
                <div className="text-xs font-bold text-gold">Platform</div>
              </div>
            </div>
            <div className="mt-auto max-w-xl">
              <div className="text-xs font-bold text-gold mb-4">Control Plane · Administração</div>
              <h2 className="text-4xl font-bold font-display tracking-[-0.04em] leading-[1.1] mb-6">
                Sua empresa num lugar só.
              </h2>
              <p className="text-lg text-white/70 leading-relaxed mb-8">
                Agenda, clientes, lembretes no WhatsApp e financeiro para beleza, estética e
                bem-estar, com atendimento individual e hora marcada.
              </p>
              <div className="flex flex-wrap gap-2">
                {["Beleza", "Estética", "Bem-estar"].map((s) => (
                  <span
                    key={s}
                    className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold text-white/70"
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
          aria-label="Identidade Brizu"
          className="hidden lg:flex flex-col bg-marinho p-12 text-white relative overflow-hidden"
        >
          <div className="absolute inset-0 bg-noise opacity-10" aria-hidden="true" />
          <div className="relative z-10 flex flex-col h-full">
            {lojaDoRetorno ? (
              <a
                href={lojaDoRetorno}
                className="flex items-center gap-3 w-fit any-pointer-coarse:min-h-11"
                aria-label="Voltar para a página da empresa"
              >
                <BrizuLogo size={48} className="rounded-xl" />
                <BrizuWordmark size="lg" tone="dark" />
              </a>
            ) : (
              <Link
                to="/"
                className="flex items-center gap-3 w-fit any-pointer-coarse:min-h-11"
                aria-label="Brizu — Início"
              >
                <BrizuLogo size={48} className="rounded-xl" />
                <BrizuWordmark size="lg" tone="dark" />
              </Link>
            )}
            <div className="mt-auto max-w-xl">
              <h2 className="text-5xl font-bold font-display tracking-[-0.04em] leading-[1.08] mb-6">
                Gestão profissional para negócios de beleza e bem-estar que querem crescer.
              </h2>
              <p className="text-lg text-white/70 leading-relaxed">
                Agenda online, sinal via Pix contra falta, lembretes no WhatsApp, caixa e comissões:
                as mesmas funções em todo plano, do profissional sozinho à equipe grande.
              </p>
            </div>
          </div>
        </section>
      )}

      <main className="flex items-center justify-center p-5 sm:p-8 lg:p-12">
        <Card className="w-full max-w-[440px] p-6 sm:p-8 border-none shadow-none bg-transparent">
          <div className="lg:hidden mb-8 flex justify-center">
            {/* vitrine isolada (G1b): vindo do agendamento de uma loja, o logo volta
                para a página dela, não para a home com o diretório */}
            {lojaDoRetorno ? (
              <a href={lojaDoRetorno} aria-label="Voltar para a página da empresa">
                <BrizuLogo size={64} className="rounded-2xl" />
              </a>
            ) : (
              <Link to="/" aria-label="Brizu — Início">
                <BrizuLogo size={64} className="rounded-2xl" />
              </Link>
            )}
          </div>

          {/* o h1 da tela em toda largura; o título do painel (só de lg em diante) é h2 */}
          <h1 className="text-2xl font-bold font-display tracking-tight">
            {isSignup ? "Crie sua conta" : "Acesse sua conta"}
          </h1>
          <p className="mt-1 text-muted-foreground text-sm">
            {ehControlPlane
              ? "Acesso administrativo — Brizu"
              : isSignup
                ? "Cadastre sua empresa para começar"
                : "Entre com suas credenciais Brizu"}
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
              <TurnstileWidget
                ref={waCaptchaRef}
                acao="login_whatsapp"
                onToken={setWaCaptcha}
                onAtivo={setWaCaptchaAtivo}
              />
              <Button
                onClick={handleSendOtp}
                disabled={waBusy}
                className="h-11 bg-whatsapp hover:bg-whatsapp-hover text-white font-bold"
              >
                {waBusy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                Enviar código
              </Button>
              <Button variant="ghost" onClick={() => setWaMode("hidden")}>
                Voltar
              </Button>
            </div>
          ) : waMode === "email" ? (
            <CodigoDoEmail
              email={porEmail.email}
              ocupado={waBusy}
              onConfirmar={(code) =>
                void entrarCom(() => confirmarPorEmail({ data: { pedido: porEmail.pedido, code } }))
              }
              onNaoEMeu={() => entrarCom(() => contaVazia({ data: { pedido: porEmail.pedido } }))}
              onVoltar={() => setWaMode("phone")}
            />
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
                className="h-11 bg-gold text-gold-foreground font-bold"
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
              {recusaExterna && (
                <p
                  role="alert"
                  className="mb-3 rounded-md border border-border bg-muted p-3 text-sm"
                >
                  {recusaExterna}
                </p>
              )}
              {search.motivo === "sem-conexao" && (
                <p
                  role="status"
                  className="mb-3 rounded-md border border-border bg-muted p-3 text-sm"
                >
                  Não foi possível confirmar sua sessão (sem conexão). Confira a internet e entre de
                  novo; você volta para onde estava.
                </p>
              )}
              {avisoDoCodigo && (
                <p
                  role="alert"
                  className="mt-6 rounded-md border border-border bg-muted p-3 text-sm"
                >
                  {avisoDoCodigo}
                </p>
              )}
              <form
                method="post"
                onSubmit={handleSubmit(onSubmit)}
                onInput={contarCadastro}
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
                    className="h-11 bg-muted/40"
                    {...register("email", { onChange: descartarAviso })}
                    aria-invalid={errors.email ? true : undefined}
                    aria-describedby={errors.email ? "email-erro" : undefined}
                  />
                  {errors.email && (
                    <p id="email-erro" className="text-xs text-destructive">
                      {errors.email.message}
                    </p>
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
                      className="text-xs font-medium text-primary hover:underline any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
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
                    className="h-11 bg-muted/40"
                    {...register("password")}
                    aria-invalid={errors.password ? true : undefined}
                    aria-describedby={errors.password ? "password-erro" : undefined}
                  />
                  {errors.password && (
                    <p id="password-erro" className="text-xs text-destructive">
                      {errors.password.message}
                    </p>
                  )}
                </div>

                <div className="flex items-center space-x-2 my-1">
                  <Checkbox
                    id="remember"
                    checked={remember}
                    onCheckedChange={(checked) => setRemember(checked === true)}
                  />
                  <Label
                    htmlFor="remember"
                    // a caixa é pequena; em tela de toque o rótulo (que também marca) tem 44 px
                    className="text-sm font-normal cursor-pointer any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
                  >
                    Lembrar e-mail neste dispositivo
                  </Label>
                </div>

                <TurnstileWidget
                  ref={captchaRef}
                  acao={isSignup ? "cadastro" : "login"}
                  escopo="supabase"
                  onToken={setCaptcha}
                  onAtivo={setCaptchaAtivo}
                />
                <div>
                  <Button
                    type="submit"
                    disabled={!hydrated || submitting}
                    className="h-11 w-full bg-gold hover:bg-gold/90 text-gold-foreground font-bold"
                  >
                    {submitting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                    {isSignup ? "Criar conta" : "Entrar"}
                  </Button>

                  <div
                    className={
                      senhaRecusada && !isSignup
                        ? "mt-4 rounded-md border border-border bg-muted/40 p-3 text-sm"
                        : undefined
                    }
                  >
                    {/* a região existe antes do texto, para o leitor de tela anunciar */}
                    <div role="status">
                      {senhaRecusada && !isSignup && (
                        <p>
                          Confirmou o cadastro em outro aparelho? Por segurança, a senha pode ter
                          sido redefinida. Se a senha nova também não entrar, fale com o suporte.
                        </p>
                      )}
                    </div>
                    {senhaRecusada && !isSignup && (
                      <button
                        type="button"
                        onClick={handleForgotPassword}
                        className="mt-1 font-semibold text-primary underline underline-offset-4 any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
                      >
                        Esqueci minha senha
                      </button>
                    )}
                  </div>
                </div>

                {!isSignup && (
                  <button
                    type="button"
                    onClick={handleMagicLink}
                    disabled={magicSending}
                    className="text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-50 any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center any-pointer-coarse:justify-center"
                  >
                    {magicSending ? "Enviando link mágico..." : "Entrar com link mágico"}
                  </button>
                )}
                {!isSignup && (
                  <Link
                    to="/auth/recuperar-conta"
                    className="text-center text-sm font-medium text-muted-foreground hover:text-foreground any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center any-pointer-coarse:justify-center"
                  >
                    Perdi o acesso ao meu e-mail
                  </Link>
                )}
              </form>

              <div className="my-6 flex items-center gap-3">
                <div className="h-px flex-1 bg-border" />
                <span className="text-xs font-medium text-muted-foreground">Ou continue com</span>
                <div className="h-px flex-1 bg-border" />
              </div>

              <div className="grid gap-3">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  disabled={!hydrated || !passkeySupported || passkeyBusy}
                  onClick={handlePasskey}
                >
                  {passkeyBusy ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Fingerprint className="mr-2 h-4 w-4" aria-hidden="true" />
                  )}
                  Entrar com chave de acesso
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => {
                    contarCadastro();
                    setWaMode("phone");
                  }}
                >
                  <LogoMarca marca="whatsapp" className="mr-2" />
                  WhatsApp
                </Button>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => handleOAuth("google")}
                >
                  <LogoMarca marca="google" className="mr-2" />
                  Google
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => handleOAuth("apple")}
                >
                  <LogoMarca marca="apple" className="mr-2" />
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
                      className="inline-flex min-h-6 any-pointer-coarse:min-h-11 items-center font-bold text-foreground hover:underline"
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
                      className="inline-flex min-h-6 any-pointer-coarse:min-h-11 items-center font-bold text-foreground hover:underline"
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
