import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { obterConfigTurnstile } from "@/lib/conta/turnstile.functions";

/**
 * Widget do Cloudflare Turnstile ("não sou robô"), renderização explícita.
 *
 * - Quem decide se está ligado é o SERVIDOR (obterConfigTurnstile): o widget
 *   aparece exatamente quando o servidor exige o token. onAtivo avisa o
 *   formulário, que só exige o token nesse caso.
 * - escopo "supabase" (login/cadastro/senha por e-mail): o token vai ao Supabase
 *   Auth, então só liga quando o servidor declara que o captcha do Supabase
 *   está configurado com o mesmo widget (TURNSTILE_SUPABASE).
 * - Se a configuração ou o script não carregarem, a proteção NÃO é pulada: o
 *   formulário continua exigindo o token e o widget mostra "Tentar de novo".
 * - onToken recebe o token (válido 300 s, uso único) ou null quando expira,
 *   falha ou a tela muda.
 * - reset() pede um token novo: chamar depois de cada envio (em finally).
 */
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type Turnstile = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

type Config = {
  chave: string | null;
  supabase: boolean;
  invalida?: boolean;
  /** o captcha do Supabase Auth foi declarado (mesmo com configuração inválida) */
  supabaseDeclarado?: boolean;
};

// a configuração vale para a página inteira, mas por pouco tempo: depois de um
// deploy ou troca de chaves, a aba aberta passa a ver o estado novo
const VALIDADE_CONFIG_MS = 60_000;
let config: { promessa: Promise<Config>; em: number } | null = null;
function configDoServidor(): Promise<Config> {
  if (!config || Date.now() - config.em > VALIDADE_CONFIG_MS) {
    const promessa = obterConfigTurnstile().catch((e: unknown) => {
      config = null; // falhou: a próxima tentativa pergunta de novo
      throw e;
    });
    config = { promessa, em: Date.now() };
  }
  return config.promessa;
}
/** Esquece a configuração (o servidor recusou o token ou disse indisponível). */
function invalidarConfigTurnstile(): void {
  config = null;
}

let carregando: Promise<Turnstile> | null = null;
function carregarScript(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (carregando) return carregando;
  let tag: HTMLScriptElement | null = null;
  carregando = new Promise<Turnstile>((ok, falha) => {
    const s = document.createElement("script");
    tag = s;
    s.src = SCRIPT;
    s.async = true;
    s.defer = true;
    s.onload = () => (window.turnstile ? ok(window.turnstile) : falha(new Error("turnstile")));
    s.onerror = () => falha(new Error("turnstile"));
    document.head.appendChild(s);
  }).catch((e: unknown) => {
    // falha: tira a tag quebrada e não guarda nada; "Tentar de novo" recria
    tag?.remove();
    carregando = null;
    throw e;
  });
  return carregando;
}

export type TurnstileHandle = {
  reset: () => void;
  /** pergunta a configuração de novo e remonta (servidor exigiu ou ficou indisponível) */
  recarregar: () => void;
};

type Props = {
  /** nome da tela; o servidor confere que o token é desta ação */
  acao:
    | "agendar"
    | "denunciar"
    | "login_whatsapp"
    | "pedir_exclusao"
    | "resgate"
    | "login"
    | "cadastro"
    | "recuperar_senha";
  /** "app": o servidor do Brizu confere o token; "supabase": o Supabase Auth confere */
  escopo?: "app" | "supabase";
  onToken: (token: string | null) => void;
  /** true quando o token é exigido (o formulário deve exigir também) */
  onAtivo?: (ativo: boolean) => void;
  className?: string;
};

type Estado = "carregando" | "pronto" | "falhou" | "indisponivel" | "sem_config" | "desligado";

// botão de texto dentro da frase; com toque o alvo chega a 44 px sem mexer no mouse
const BOTAO_DE_TEXTO =
  "font-medium underline underline-offset-2 any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center";

export const TurnstileWidget = forwardRef<TurnstileHandle, Props>(function TurnstileWidget(
  { acao, escopo = "app", onToken, onAtivo, className },
  ref,
) {
  const caixa = useRef<HTMLDivElement>(null);
  const id = useRef<string | null>(null);
  const aoToken = useRef(onToken);
  aoToken.current = onToken;
  const aoAtivo = useRef(onAtivo);
  aoAtivo.current = onAtivo;
  const [estado, setEstado] = useState<Estado>("carregando");
  const [tentativa, setTentativa] = useState(0);

  useImperativeHandle(ref, () => ({
    reset: () => {
      aoToken.current(null);
      if (id.current && window.turnstile) window.turnstile.reset(id.current);
    },
    recarregar: () => {
      invalidarConfigTurnstile();
      setTentativa((n) => n + 1);
    },
  }));

  useEffect(() => {
    let vivo = true;
    // tela nova (ex.: entrar ↔ cadastrar): o token antigo não vale para ela
    aoToken.current(null);
    setEstado("carregando");
    const exigidoSemWidget = (e: "falhou" | "indisponivel") => {
      if (!vivo) return;
      // sem confirmação do servidor, a proteção continua exigida (sem atalho)
      aoToken.current(null);
      aoAtivo.current?.(true);
      setEstado(e);
    };
    const falhou = () => exigidoSemWidget("falhou");
    configDoServidor()
      .then((c) => {
        if (!vivo) return;
        // e-mail sem o captcha do Supabase declarado: quem decide é o Supabase
        if (escopo === "supabase" && !c.supabaseDeclarado && !c.supabase) {
          aoAtivo.current?.(false);
          setEstado("desligado");
          return;
        }
        // configuração inválida no servidor: exigido e indisponível (sem atalho)
        if (c.invalida) {
          exigidoSemWidget("indisponivel");
          return;
        }
        const chave = escopo === "supabase" && !c.supabase ? null : c.chave;
        aoAtivo.current?.(!!chave);
        if (!chave) {
          setEstado("desligado");
          return;
        }
        return carregarScript().then((t) => {
          if (!vivo || !caixa.current) return;
          id.current = t.render(caixa.current, {
            sitekey: chave,
            action: acao,
            theme: "auto",
            size: "flexible",
            language: "pt-br",
            callback: (token: string) => aoToken.current(token),
            "expired-callback": () => aoToken.current(null),
            "error-callback": () => aoToken.current(null),
          });
          setEstado("pronto");
        });
      })
      .catch(() => {
        // sem a configuração: no e-mail, o Supabase decide (não trava o login);
        // no Brizu (agendamento, WhatsApp), segue exigindo com "tente de novo"
        if (escopo === "supabase") {
          if (!vivo) return;
          aoAtivo.current?.(false);
          // não trava o envio, mas oferece recarregar (se o Supabase exigir o token)
          setEstado("sem_config");
          return;
        }
        falhou();
      });
    return () => {
      vivo = false;
      if (id.current && window.turnstile) window.turnstile.remove(id.current);
      id.current = null;
      // o widget saiu da tela: o token dele não vale mais
      aoToken.current(null);
      aoAtivo.current?.(false);
    };
  }, [acao, escopo, tentativa]);

  return (
    <div className={className}>
      {/* a caixa sempre existe (o servidor decide depois): vazia quando desligado */}
      <div ref={caixa} data-turnstile={acao} />
      {estado === "indisponivel" && (
        <p role="alert" className="text-sm text-destructive">
          A verificação “não sou robô” está temporariamente indisponível.{" "}
          <button
            type="button"
            className={BOTAO_DE_TEXTO}
            onClick={() => {
              invalidarConfigTurnstile();
              setTentativa((n) => n + 1);
            }}
          >
            Tentar de novo
          </button>
        </p>
      )}
      {estado === "sem_config" && (
        <p className="text-sm text-muted-foreground">
          Não carregamos a verificação “não sou robô”. Se o envio for recusado,{" "}
          <button
            type="button"
            className={BOTAO_DE_TEXTO}
            onClick={() => {
              invalidarConfigTurnstile();
              setTentativa((n) => n + 1);
            }}
          >
            carregue de novo
          </button>
          .
        </p>
      )}
      {estado === "falhou" && (
        <p role="alert" className="text-sm text-destructive">
          Não foi possível carregar a verificação “não sou robô”. Confira a conexão (ou se um
          bloqueador está barrando a Cloudflare) e{" "}
          <button
            type="button"
            className={BOTAO_DE_TEXTO}
            onClick={() => setTentativa((n) => n + 1)}
          >
            tente de novo
          </button>
          .
        </p>
      )}
    </div>
  );
});
