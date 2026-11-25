import { useState, type ReactNode } from "react";
import {
  Smartphone,
  Bell,
  CalendarCheck,
  WifiOff,
  Fingerprint,
  Download,
  Share,
  CheckCircle2,
  MoreVertical,
} from "lucide-react";
import { instalarApp, usePwaInstall } from "@/lib/pwa-install";
import { cn } from "@/lib/utils";
import { getStoreLinks, type StoreLinks } from "@/lib/mobile/store-links";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";

/**
 * Seção de divulgação dos aplicativos nativos.
 *
 * Logo, cores e tipografia vêm do tema e da vertical do Brizu.
 *
 * Instalação pelo navegador (PWA) já funciona hoje: veja `InstalarAgora`.
 *
 * REGRA DE HONESTIDADE: os apps ainda não estão nas lojas. Enquanto
 * `ANDROID_STORE_URL` / `IOS_APP_STORE_URL` não forem configuradas com URLs
 * oficiais, os badges são blocos inertes com o rótulo "Em breve" — sem `href`,
 * sem `#`, sem foco de teclado e sem cursor de link. Nenhuma disponibilidade é
 * insinuada. Quando as URLs existirem, a mesma seção passa a exibir badges
 * clicáveis, só por configuração, sem redesenho.
 */
export function AppPromoSection({
  logo,
  className,
  screenshot,
}: {
  /** Logo oficial do produto, fornecida por quem monta a landing. */
  logo: ReactNode;
  className?: string;
  screenshot?: string;
}) {
  const links = getStoreLinks();
  const vertical = CURRENT_VERTICAL;

  const capabilities = [
    { icon: Bell, label: "Avisos de agendamento na hora" },
    { icon: CalendarCheck, label: "Agenda do dia no bolso" },
    { icon: Fingerprint, label: "Entrada por biometria" },
    { icon: WifiOff, label: "Consulta mesmo com sinal ruim" },
  ];

  return (
    <section
      aria-labelledby="app-promo-title"
      className={cn("relative overflow-hidden px-6 py-20 md:px-12 md:py-28", className)}
    >
      <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-2 lg:gap-20">
        <div className="space-y-8 text-center lg:text-left">
          <div className="flex justify-center lg:justify-start">{logo}</div>

          <div className="space-y-4">
            <span className="inline-flex items-center gap-2 rounded-full border border-current/20 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.25em] opacity-70">
              <Smartphone className="h-3 w-3" aria-hidden="true" />
              Aplicativo
            </span>
            <h2
              id="app-promo-title"
              className="font-display text-3xl font-black uppercase leading-[0.95] tracking-tighter md:text-5xl"
            >
              {vertical.productName}
              <br />
              <span className="text-primary">no seu celular</span>
            </h2>
            <p className="mx-auto max-w-md text-base opacity-80 md:text-lg lg:mx-0">
              O mesmo sistema que você usa no computador, com o que só o aplicativo entrega:
              notificação de verdade, biometria e acesso rápido à agenda.
            </p>
          </div>

          <ul className="mx-auto grid max-w-md grid-cols-1 gap-3 text-left sm:grid-cols-2 lg:mx-0">
            {capabilities.map(({ icon: Icon, label }) => (
              <li key={label} className="flex items-start gap-2.5 text-sm">
                <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <span className="opacity-85">{label}</span>
              </li>
            ))}
          </ul>

          <InstalarAgora />
          <StoreBadges links={links} />
        </div>

        <div className="flex justify-center lg:justify-end">
          <PhoneMockup logo={logo} screenshot={screenshot} />
        </div>
      </div>
    </section>
  );
}

/**
 * Instalação pelo navegador (PWA), disponível hoje. Usa o diálogo nativo quando
 * o navegador oferece; no iPhone e nos navegadores sem esse diálogo, mostra o
 * passo a passo em vez de um botão que não faria nada.
 */
function InstalarAgora() {
  const estado = usePwaInstall();
  const [ajuda, setAjuda] = useState(false);

  if (estado === "instalado") {
    return (
      <p
        role="status"
        className="mx-auto inline-flex items-center gap-2 rounded-full border border-current/20 px-4 py-2 text-sm font-semibold lg:mx-0"
      >
        <CheckCircle2 className="h-4 w-4 text-primary" aria-hidden="true" />
        Você já está usando o app Brizu
      </p>
    );
  }

  const aoClicar = () => {
    if (estado === "pronto") {
      void instalarApp();
      return;
    }
    setAjuda((v) => !v);
  };

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={aoClicar}
        aria-expanded={estado === "pronto" ? undefined : ajuda}
        aria-controls={estado === "pronto" ? undefined : "instalar-app-ajuda"}
        className={cn(
          "mx-auto flex min-h-[56px] w-full items-center justify-center gap-3 rounded-xl bg-primary px-6 py-3 text-primary-foreground shadow-lg transition-colors hover:bg-primary/90 sm:w-auto lg:mx-0",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2",
        )}
      >
        <Download className="h-5 w-5 shrink-0" aria-hidden="true" />
        <span className="text-left leading-tight">
          <span className="block text-[10px] font-semibold uppercase tracking-widest opacity-90">
            Grátis, sem loja
          </span>
          <span className="block font-display text-base font-bold">Instalar o app agora</span>
        </span>
      </button>

      {ajuda && estado !== "pronto" ? (
        <div
          id="instalar-app-ajuda"
          className="rounded-xl border border-current/20 bg-background/60 p-4 text-left text-sm"
        >
          {estado === "ios" ? (
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>Abra esta página no Safari.</li>
              <li>
                Toque em <Share className="inline h-4 w-4 align-text-bottom" aria-hidden="true" />{" "}
                <strong>Compartilhar</strong>, na barra de baixo.
              </li>
              <li>
                Escolha <strong>Adicionar à Tela de Início</strong> e confirme.
              </li>
            </ol>
          ) : (
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>
                Abra o menu do navegador{" "}
                <MoreVertical className="inline h-4 w-4 align-text-bottom" aria-hidden="true" />.
              </li>
              <li>
                Toque em <strong>Instalar app</strong> ou <strong>Adicionar à tela inicial</strong>.
              </li>
              <li>O ícone do Brizu aparece junto dos seus aplicativos.</li>
            </ol>
          )}
        </div>
      ) : null}
    </div>
  );
}

function StoreBadges({ links }: { links: StoreLinks }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-col items-stretch justify-center gap-3 sm:flex-row lg:justify-start">
        <StoreBadge
          store="Google Play"
          caption="Disponível no"
          href={links.android}
          brand="Android"
        />
        <StoreBadge store="App Store" caption="Baixe na" href={links.ios} brand="iPhone" />
      </div>

      {!links.anyAvailable ? (
        <p role="status" className="text-xs opacity-70">
          Aplicativos em revisão nas lojas. Enquanto isso, instale direto do navegador: ícone na
          tela inicial, abre em tela cheia e funciona como um app.
        </p>
      ) : null}
    </div>
  );
}

function StoreBadge({
  store,
  caption,
  href,
  brand,
}: {
  store: string;
  caption: string;
  href: string | null;
  brand: string;
}) {
  const base =
    "flex min-h-[56px] items-center gap-3 rounded-xl border px-5 py-3 text-left transition-colors";

  /*
   * Sem URL oficial o badge NÃO é um link: nada de `<a href="#">`, que é
   * focável, clicável e mente sobre a disponibilidade. É um bloco inerte,
   * marcado com `aria-disabled` para o leitor de tela.
   */
  if (!href) {
    return (
      <div aria-disabled="true" className={cn(base, "cursor-default border-current/25 opacity-85")}>
        <Smartphone className="h-6 w-6 shrink-0" aria-hidden="true" />
        <span className="leading-tight">
          <span className="block text-[10px] uppercase tracking-widest opacity-70">
            Em breve para {brand}
          </span>
          <span className="block font-display text-base font-bold">{store}</span>
        </span>
      </div>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        base,
        "border-current/25 hover:border-primary hover:text-primary",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2",
      )}
    >
      <Smartphone className="h-6 w-6 shrink-0" aria-hidden="true" />
      <span className="leading-tight">
        <span className="block text-[10px] uppercase tracking-widest opacity-70">{caption}</span>
        <span className="block font-display text-base font-bold">{store}</span>
      </span>
    </a>
  );
}

/**
 * Moldura de celular desenhada em CSS, com a logo oficial dentro — e não um
 * screenshot ilustrativo de um app que a pessoa ainda não pode instalar.
 */
function PhoneMockup({ logo, screenshot }: { logo: ReactNode; screenshot?: string }) {
  return (
    <div
      aria-hidden="true"
      className="relative aspect-[9/19] w-[240px] overflow-hidden rounded-[2.5rem] border-[6px] border-current/20 bg-background/40 p-3 shadow-2xl backdrop-blur sm:w-[270px]"
    >
      <div className="absolute left-1/2 top-3 z-10 h-1.5 w-16 -translate-x-1/2 rounded-full bg-current/25" />
      {screenshot ? (
        <img
          src={screenshot}
          alt="Aplicativo Brizu no celular — agenda do dia"
          width={270}
          height={570}
          loading="lazy"
          decoding="async"
          className="h-full w-full rounded-[1.9rem] object-cover object-top"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-6 rounded-[1.9rem] bg-gradient-to-b from-transparent to-current/5">
          <div className="scale-125">{logo}</div>
        </div>
      )}
    </div>
  );
}
