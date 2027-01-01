import { Moon, Phone, Sun } from "lucide-react";
import { useTheme } from "@/components/theme-context";
import { useHydrated } from "@/hooks/use-hydrated";
import { LogoMarca } from "@/components/logo-marca";
import { PularParaConteudo } from "@/components/pular-para-conteudo";
import { abrirPreferenciasDeCookies } from "@/lib/conta/consentimento";
import { cn } from "@/lib/utils";
import { FORMATO_DO_SLUG } from "@/lib/loja/slugs-reservados";
import { iniciais } from "@/lib/loja/vitrine-isolada";

/*
 * MODO VITRINE ISOLADA (frente G1 do PLANO).
 *
 * Quem chega pelo link de uma loja (/<slug>, /agendar/<slug>, pagamento do
 * agendamento, links de e-mail e WhatsApp) vê só a identidade daquela loja.
 * Nada de cabeçalho global do Brizu, busca, "Estabelecimentos" ou lista de
 * outras lojas: o salão divulgou o próprio link e não pode ver o cliente sair
 * dali para um concorrente. A navegação do marketplace continua nas páginas do
 * diretório (/sou-cliente, /buscar).
 *
 * Os únicos links daqui para o Brizu são os legais (termos e privacidade) e a
 * reabertura das preferências de cookies, exigida pela LGPD.
 */

/** Alvo de toque de 44 px em tela de toque; texto pequeno no mouse. */
const ALVO =
  "inline-flex items-center justify-center any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11";

type IdentidadeDaLoja = {
  nome: string;
  /** Endereço da página da loja (/<slug>); sem ele o nome não vira link. */
  href?: string | null;
  logoUrl?: string | null;
  whatsapp?: string | null;
  telefone?: string | null;
};

function SelecaoDeTema() {
  const { theme, setTheme } = useTheme();
  const hidratado = useHydrated();
  const escuro =
    theme === "dark" ||
    (theme === "system" && hidratado && window.matchMedia("(prefers-color-scheme: dark)").matches);
  return (
    <button
      type="button"
      onClick={() => setTheme(escuro ? "light" : "dark")}
      className={cn(
        ALVO,
        "h-9 w-9 rounded-full border border-border text-muted-foreground transition-colors hover:border-gold hover:text-gold-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
      aria-label={escuro ? "Mudar para modo claro" : "Mudar para modo escuro"}
    >
      {escuro ? (
        <Sun className="h-4 w-4" aria-hidden="true" />
      ) : (
        <Moon className="h-4 w-4" aria-hidden="true" />
      )}
    </button>
  );
}

/**
 * Cabeçalho da vitrine: logo (ou iniciais), nome e contato da própria loja.
 * Fica no fluxo da página (não é fixo), então ninguém precisa reservar espaço.
 */
export function VitrineCabecalho({ loja }: { loja: IdentidadeDaLoja }) {
  const marca = (
    <>
      {loja.logoUrl ? (
        <img
          src={loja.logoUrl}
          alt=""
          width={40}
          height={40}
          className="h-10 w-10 shrink-0 rounded-full border border-border object-cover"
        />
      ) : (
        <span
          aria-hidden="true"
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-gold text-sm font-bold text-gold-foreground"
        >
          {iniciais(loja.nome)}
        </span>
      )}
      {/* o nome como foi cadastrado, sem maiúsculas forçadas: na página da loja o título (h1) é
          o nome, e duas versões dele gritando disputavam o olhar. No celular quebra em até duas
          linhas em vez de cortar. */}
      <span className="min-w-0 line-clamp-2 font-display text-base font-bold leading-tight [overflow-wrap:anywhere] sm:text-lg">
        {loja.nome}
      </span>
    </>
  );

  return (
    <>
      <PularParaConteudo />
      <header className="border-b border-border bg-background pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          {loja.href ? (
            <a
              href={loja.href}
              className="flex min-w-0 items-center gap-3 rounded-sm hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring any-pointer-coarse:min-h-11"
            >
              {marca}
            </a>
          ) : (
            <div className="flex min-w-0 items-center gap-3">{marca}</div>
          )}
          <div className="flex shrink-0 items-center gap-2">
            {loja.whatsapp ? (
              <a
                href={loja.whatsapp}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  ALVO,
                  "h-9 w-9 rounded-full border border-border hover:border-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                )}
                aria-label={`WhatsApp de ${loja.nome} (abre em nova aba)`}
              >
                <LogoMarca marca="whatsapp" />
              </a>
            ) : null}
            {loja.telefone ? (
              <a
                href={loja.telefone}
                className={cn(
                  ALVO,
                  "h-9 w-9 rounded-full border border-border text-muted-foreground hover:border-gold hover:text-gold-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                )}
                aria-label={`Ligar para ${loja.nome}`}
              >
                <Phone className="h-4 w-4" aria-hidden="true" />
              </a>
            ) : null}
            <SelecaoDeTema />
          </div>
        </div>
      </header>
    </>
  );
}

/**
 * Rodapé mínimo: quem opera o agendamento e os links legais. Sem busca nem lojas.
 * `oculto` guarda o lugar mas tira o rodapé de cena (e do leitor de tela): enquanto
 * a tela troca a etapa do HTML pela do rascunho, ele não anda pela página.
 * `slug`: na página do estabelecimento, leva ao pedido para apagar os dados sem ter conta. Aparece igual quando não há
 * página publicada nesse endereço: quem está fora da vitrine também recebe o pedido, e nada diz se ele existe.
 */
export function VitrineRodape({
  oculto = false,
  slug,
}: {
  oculto?: boolean;
  slug?: string | undefined;
}) {
  return (
    <footer
      className={cn(
        "border-t border-border bg-background pb-[env(safe-area-inset-bottom)]",
        oculto && "invisible",
      )}
    >
      <div className="mx-auto flex max-w-6xl flex-col items-center gap-2 px-4 py-6 text-xs text-muted-foreground sm:flex-row sm:justify-between">
        <p>
          Agendamento por <span className="font-bold text-foreground">Brizu</span>
        </p>
        <nav
          aria-label="Informações legais"
          className="flex flex-wrap items-center justify-center gap-x-4"
        >
          <a href="/termos" className={cn(ALVO, "hover:text-foreground hover:underline")}>
            Termos de uso
          </a>
          <a href="/politica" className={cn(ALVO, "hover:text-foreground hover:underline")}>
            Privacidade
          </a>
          {slug && FORMATO_DO_SLUG.test(slug) ? (
            <a
              href={`/lgpd?loja=${slug}#pedir`}
              className={cn(ALVO, "hover:text-foreground hover:underline")}
            >
              Pedir para apagar meus dados
            </a>
          ) : null}
          <button
            type="button"
            onClick={abrirPreferenciasDeCookies}
            className={cn(ALVO, "hover:text-foreground hover:underline")}
          >
            Preferências de cookies
          </button>
        </nav>
      </div>
    </footer>
  );
}
