import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import { AnimatePresence, MotionConfig, m, type Variants } from "framer-motion";
import { MovimentoSobDemanda } from "@/components/motion/movimento-sob-demanda";
import {
  Bell,
  CalendarDays,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Columns3,
  Hand,
  Heart,
  LayoutGrid,
  ListOrdered,
  MapPin,
  MessageCircle,
  Move,
  Package,
  Pause,
  PieChart,
  Play,
  QrCode,
  Receipt,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Store,
  Target,
  Undo2,
  UserCog,
  Users,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { TRIAL_LABEL } from "@/lib/financeiro/billing/trial";
import { MARCA } from "@/lib/infra/marca";
import { textoDoLembrete } from "@/lib/lembrete-texto";
import { cn } from "@/lib/utils";

/**
 * Vitrine do sistema na home: abas que trocam o "palco" (uma prévia do produto) e
 * cartões laterais ligados a ele por fios animados.
 *
 * REGRA DE HONESTIDADE: só entra aqui o que o Brizu faz hoje (conferido no código
 * em 2026-11-30, revisto em 2026-12-09): lembrete automático no WhatsApp com endereço e
 * mapa e como remarcar (hooks/barber-reminders, lib/lembrete-texto.ts), confirmação ao
 * agendar, pedido de avaliação depois do atendimento (hooks/review-requests, na página
 * da própria loja), sinal via Pix ou cartão contra falta (meios ligados
 * na subconta: quest/cobranca-cliente.server.ts), estorno pelo painel, busca por
 * cidade e por proximidade (catalogo-perto.functions.ts, lib/comum/geo.ts), papéis da
 * equipe (member_role: dona, admin, gerente, recepção, profissional), metas e estoque,
 * agenda por profissional com arrastar e soltar, kanban, lista de espera e
 * bloqueios, e as funções de todo plano pago (src/data/planos.ts). Nada de "24h",
 * cashback, clube ou várias lojas enquanto não forem conferidos na tela. A Sofia
 * atendendo ou agendando no WhatsApp só volta depois do I1 (decisão do orquestrador).
 *
 * Movimento (framer-motion): ao trocar de aba, a cena anterior sai e a nova entra
 * em ordem — primeiro o palco (escala e subida), depois os cartões deslizando em
 * direção ao centro (um após o outro, 0,08 s), e por fim os fios em SVG se
 * desenhando do cartão até o palco. A pílula da aba ativa desliza entre os botões
 * (layoutId). Quem pede menos movimento (prefers-reduced-motion) vê só o
 * esmaecer, sem deslocamento (MotionConfig reducedMotion="user"), e os fios
 * já inteiros, sem se desenhar.
 *
 * Carrossel: as abas avançam sozinhas a cada TEMPO_POR_ABA, com uma barra de
 * progresso na aba ativa. Segura enquanto o mouse está em cima, quando a vitrine
 * sai da tela ou a aba do navegador fica oculta; para de vez com clique, tecla ou
 * foco dentro dela e pelo botão de pausar (WCAG 2.2.2). Quem pede menos
 * movimento não tem troca automática.
 */

const TEMPO_POR_ABA = 6_000;

const SUAVE = [0.22, 1, 0.36, 1] as const;

const CENA: Variants = {
  oculto: {},
  visivel: {},
  saindo: { opacity: 0, y: -8, transition: { duration: 0.18, ease: "easeIn" } },
};

const PALCO: Variants = {
  oculto: { opacity: 0, scale: 0.94, y: 15 },
  visivel: { opacity: 1, scale: 1, y: 0, transition: { duration: 0.45, ease: SUAVE } },
};

const COLUNA: Variants = {
  oculto: {},
  visivel: { transition: { staggerChildren: 0.08, delayChildren: 0.28 } },
};

const CARTAO: Variants = {
  oculto: (lado: "esquerda" | "direita") => ({ opacity: 0, x: lado === "esquerda" ? -20 : 20 }),
  visivel: { opacity: 1, x: 0, transition: { duration: 0.4, ease: "easeOut" } },
};

/**
 * "Prefere menos movimento", lido do navegador e atualizado se a pessoa mudar a
 * preferência com a página aberta. No servidor (e na hidratação) vale `false`,
 * igual ao HTML gerado; o valor real entra logo depois, sem divergência.
 */
/** A medição dos fios só existe no cliente: no servidor (SSR) vira useEffect. */
const useEfeitoDeLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

const CONSULTA_MENOS_MOVIMENTO = "(prefers-reduced-motion: reduce)";
function useMenosMovimento() {
  return useSyncExternalStore(
    (avisar) => {
      const consulta = window.matchMedia?.(CONSULTA_MENOS_MOVIMENTO);
      if (!consulta) return () => undefined;
      // Safari e WebViews antigos só têm addListener/removeListener
      if (typeof consulta.addEventListener === "function") {
        consulta.addEventListener("change", avisar);
        return () => consulta.removeEventListener("change", avisar);
      }
      consulta.addListener?.(avisar);
      return () => consulta.removeListener?.(avisar);
    },
    () => !!window.matchMedia?.(CONSULTA_MENOS_MOVIMENTO).matches,
    () => false,
  );
}

/** Quando o fio i começa a se desenhar: depois de o cartão dele aparecer. */
const atrasoDoFio = (ordem: number) => 0.28 + ordem * 0.08 + 0.35;

type Cartao = { icone: typeof Bell; titulo: string; texto: string; selo?: string };
type Aba = {
  id: string;
  rotulo: string;
  icone: typeof Bell;
  esquerda: Cartao[];
  direita: Cartao[];
  palco: () => ReactNode;
};

const ABAS: Aba[] = [
  {
    id: "lembretes",
    rotulo: "Lembretes no WhatsApp",
    icone: MessageCircle,
    palco: () => <PalcoLembrete />,
    esquerda: [
      {
        icone: Bell,
        titulo: "Lembrete antes do horário",
        texto: "O Brizu envia um aviso no WhatsApp antes do atendimento.",
        selo: "Automático",
      },
      {
        icone: Star,
        titulo: "Pedido de avaliação",
        texto: "Terminou o atendimento? Vai o convite para avaliar na sua página.",
        selo: "Depois do atendimento",
      },
      {
        icone: CheckCircle2,
        titulo: "Confirmação ao agendar",
        texto: "Marcou pelo link? O cliente recebe a confirmação do horário no WhatsApp.",
        selo: "Automático",
      },
    ],
    direita: [
      {
        icone: MapPin,
        titulo: "Endereço e mapa",
        texto: "Com o endereço da loja cadastrado, o lembrete leva o link de rota até ela.",
        selo: "No lembrete",
      },
      {
        icone: CalendarClock,
        titulo: "Remarcar sem ligar",
        texto: "Quem tem conta remarca pelo app; qualquer um pode responder a mensagem.",
        selo: "No lembrete",
      },
      {
        icone: Hand,
        titulo: "Você responde quando quiser",
        texto: "As respostas dos clientes chegam na caixa de atendimento da equipe.",
        selo: "No painel",
      },
    ],
  },
  {
    id: "agenda",
    rotulo: "Agenda",
    icone: CalendarDays,
    palco: () => <PalcoAgenda />,
    esquerda: [
      {
        icone: Columns3,
        titulo: "Uma coluna por profissional",
        texto: "O dia da equipe inteira lado a lado, sem trocar de tela.",
        selo: "Dia, semana e mês",
      },
      {
        icone: Move,
        titulo: "Arrasta e pronto",
        texto: "Mudou o horário? Arraste o atendimento para o lugar novo.",
        selo: "Arrastar e soltar",
      },
      {
        icone: LayoutGrid,
        titulo: "Atendimentos por situação",
        texto:
          "Aguardando, confirmado, chegou, finalizado, faltou e cancelado: cada um na sua coluna.",
        selo: "Por situação",
      },
    ],
    direita: [
      {
        icone: ListOrdered,
        titulo: "Lista de espera",
        texto: "Quem chegou sem horário entra na fila e é chamado da própria agenda.",
        selo: "Sem confusão",
      },
      {
        icone: ShieldCheck,
        titulo: "Almoço e folga protegidos",
        texto: "Bloqueie um período e o sistema não deixa marcar nele.",
        selo: "Bloqueios",
      },
      {
        icone: Sparkles,
        titulo: "Horários livres à vista",
        texto: "Os próximos horários disponíveis aparecem prontos para encaixar.",
        selo: "Encaixe rápido",
      },
    ],
  },
  {
    id: "sinal",
    rotulo: "Sinal antecipado",
    icone: QrCode,
    palco: () => <PalcoSinal />,
    esquerda: [
      {
        icone: ShieldCheck,
        titulo: "Menos falta",
        texto: "Com um valor adiantado, o cliente pensa duas vezes antes de faltar sem avisar.",
        selo: "Contra falta",
      },
      {
        icone: Target,
        titulo: "Você define o valor",
        texto: "Escolha quanto cobrar de sinal e em quais serviços ele vale.",
        selo: "Configurável",
      },
    ],
    direita: [
      {
        icone: Wallet,
        titulo: "Pix ou cartão",
        texto: "O cliente escolhe como pagar na hora de confirmar o agendamento.",
        selo: "Na confirmação",
      },
      {
        icone: Undo2,
        titulo: "Estorno pelo painel",
        texto: "Precisou devolver? Peça o estorno pelo painel e acompanhe até ele cair.",
        selo: "Sem planilha",
      },
    ],
  },
  {
    id: "caixa",
    rotulo: "Caixa e comissões",
    icone: Receipt,
    palco: () => <PalcoCaixa />,
    esquerda: [
      {
        icone: ClipboardList,
        titulo: "Comanda do atendimento",
        texto: "Serviço e produto na mesma comanda, fechada no caixa.",
        selo: "Caixa",
      },
      {
        icone: Package,
        titulo: "Estoque junto",
        texto: "Os produtos que você vende e usa ficam controlados no mesmo lugar.",
        selo: "Estoque",
      },
      {
        icone: UserCog,
        titulo: "Cada um vê o seu",
        texto: "Perfis de acesso por função: recepção, profissional, gerência e administração.",
        selo: "Permissões",
      },
    ],
    direita: [
      {
        icone: Users,
        titulo: "Comissão por profissional",
        texto: "Calculada a partir dos atendimentos, sem conta de cabeça no fim do mês.",
        selo: "Comissões",
      },
      {
        icone: Target,
        titulo: "Metas da equipe",
        texto: "Defina metas de faturamento e acompanhe quem está chegando lá.",
        selo: "Metas",
      },
      {
        icone: PieChart,
        titulo: "Relatórios do negócio",
        texto: "Faturamento, atendimentos e clientes em relatórios básicos e gerenciais.",
        selo: "Relatórios",
      },
    ],
  },
  {
    id: "marketplace",
    rotulo: "Vitrine no Brizu",
    icone: Store,
    palco: () => <PalcoMarketplace />,
    esquerda: [
      {
        icone: Search,
        titulo: "Sua página na busca",
        texto: "Quem procura o serviço na sua cidade pode encontrar a sua página no Brizu.",
        selo: "Busca",
      },
      {
        icone: MapPin,
        titulo: "Perto de quem procura",
        texto: "Busca por cidade e por proximidade, com os serviços que você oferece.",
        selo: "Por cidade",
      },
    ],
    direita: [
      {
        icone: Star,
        titulo: "Avaliações na sua página",
        texto: "As notas dos clientes ajudam quem ainda não te conhece a escolher.",
        selo: "Prova social",
      },
      {
        icone: CheckCircle2,
        titulo: "Agendamento pela sua página",
        texto: `Seu link curto (${MARCA.dominio}/seu-negocio) leva à sua página, com o botão de agendar.`,
        selo: "Link próprio",
      },
    ],
  },
];

/** A vitrine com os recursos de animação sob demanda (dimensão 5, F5c). */
export function VitrineSistema({ className }: { className?: string }) {
  return (
    <MovimentoSobDemanda>
      <ConteudoDaVitrine className={className} />
    </MovimentoSobDemanda>
  );
}

function ConteudoDaVitrine({ className }: { className?: string }) {
  const [ativa, setAtiva] = useState(ABAS[0]!.id);
  const base = useId();
  const botoes = useRef<Array<HTMLButtonElement | null>>([]);
  const aba = ABAS.find((a) => a.id === ativa) ?? ABAS[0]!;

  // ---- carrossel: avança sozinho enquanto ninguém está mexendo ----
  const secao = useRef<HTMLElement>(null);
  const menosMovimento = useMenosMovimento();
  const [pausado, setPausado] = useState(false);
  const [mexendo, setMexendo] = useState(false);
  const [naTela, setNaTela] = useState(false);
  const [paginaVisivel, setPaginaVisivel] = useState(true);
  // foco de teclado no próprio botão de pausar: segura enquanto ele estiver focado
  const [focoNoControle, setFocoNoControle] = useState(false);
  const rodando =
    !menosMovimento && !pausado && !mexendo && !focoNoControle && naTela && paginaVisivel;

  useEffect(() => {
    const aoMudarVisibilidade = () => setPaginaVisivel(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", aoMudarVisibilidade);
    aoMudarVisibilidade(); // montou já em aba oculta (pré-render, segundo plano)
    const el = secao.current;
    let io: IntersectionObserver | undefined;
    if (el && typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(([e]) => setNaTela(!!e?.isIntersecting), {
        // limiar 0 + margem: no celular a seção é bem mais alta que a tela e nunca
        // chegaria a uma fração grande visível
        threshold: 0,
        rootMargin: "-15% 0px -15% 0px",
      });
      io.observe(el);
    }
    // sem a API não dá para saber se a vitrine está na tela: não gira sozinha
    // (naTela fica false; as abas seguem funcionando no clique)
    return () => {
      io?.disconnect();
      document.removeEventListener("visibilitychange", aoMudarVisibilidade);
    };
  }, []);

  useEffect(() => {
    if (!rodando) return;
    const t = window.setTimeout(() => {
      // troca a aba sem mover o foco (quem usa teclado não perde o lugar)
      setAtiva((atual) => {
        const i = ABAS.findIndex((a) => a.id === atual);
        return ABAS[(i + 1) % ABAS.length]!.id;
      });
    }, TEMPO_POR_ABA);
    return () => window.clearTimeout(t);
  }, [rodando, ativa]);

  // Mouse em cima (inclusive no botão de pausar) segura a troca enquanto estiver
  // lá. Clique, tecla ou foco dentro da vitrine param a troca DE VEZ (quem está
  // lendo ou navegando não perde o lugar); só o botão "Continuar" religa. O
  // próprio botão fica de fora, senão "Continuar" pausaria de novo na hora.
  const ehControle = (alvo: EventTarget | null) =>
    alvo instanceof Element && !!alvo.closest("[data-controle-carrossel]");
  const interagiu = (e: { target: EventTarget | null }) => {
    if (!ehControle(e.target)) setPausado(true);
  };
  const segurar = {
    onPointerEnter: () => setMexendo(true),
    onPointerLeave: () => setMexendo(false),
    onPointerDown: interagiu,
    onKeyDown: interagiu,
    onFocus: (e: FocusEvent<HTMLDivElement>) => {
      if (ehControle(e.target)) setFocoNoControle(true);
      else interagiu(e);
    },
    onBlur: (e: FocusEvent<HTMLDivElement>) => {
      if (ehControle(e.target)) setFocoNoControle(false);
    },
  };

  // Teclado das abas (padrão WAI-ARIA): setas trocam e focam, Home/End vão às pontas.
  function aoTeclar(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const ir = (j: number) => {
      const n = (j + ABAS.length) % ABAS.length;
      setAtiva(ABAS[n]!.id);
      botoes.current[n]?.focus();
    };
    if (e.key === "ArrowRight") ir(i + 1);
    else if (e.key === "ArrowLeft") ir(i - 1);
    else if (e.key === "Home") ir(0);
    else if (e.key === "End") ir(ABAS.length - 1);
    else return;
    e.preventDefault();
  }

  const demo = `https://wa.me/${MARCA.whatsappSuporte}?text=${encodeURIComponent(
    "Olá! Quero agendar uma demonstração do Brizu.",
  )}`;

  return (
    <section
      ref={secao}
      aria-labelledby={`${base}-titulo`}
      className={cn("relative overflow-hidden bg-background py-16 sm:py-24", className)}
    >
      {/* brilho de fundo, só decorativo */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-24 mx-auto h-72 max-w-4xl rounded-full bg-gold/10 blur-3xl"
      />
      <div className="relative mx-auto w-full max-w-6xl px-4">
        <h2
          id={`${base}-titulo`}
          className="text-center font-display text-3xl font-black sm:text-4xl"
        >
          O Brizu trabalhando enquanto você atende
        </h2>
        <p className="mx-auto mt-3 max-w-2xl text-center text-muted-foreground">
          Escolha uma parte do sistema e veja como ela tira trabalho das suas mãos.
        </p>
        <p className="mx-auto mt-1 max-w-2xl text-center text-xs text-muted-foreground">
          Telas com dados ilustrativos: nomes, números e avaliações são exemplos.
        </p>

        <MotionConfig reducedMotion="user">
          {/* abas: uma pílula de fundo suave; quebram linha no celular (sem rolagem
              lateral) e a pílula ativa desliza entre os botões (layoutId) */}
          <div {...segurar}>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-2">
              <div
                role="tablist"
                aria-label="Partes do sistema"
                className="flex flex-wrap justify-center gap-1 rounded-3xl border border-border bg-muted/70 p-1.5 sm:rounded-full"
              >
                {ABAS.map((a, i) => {
                  const sel = a.id === ativa;
                  const Icone = a.icone;
                  return (
                    <button
                      key={a.id}
                      ref={(el) => {
                        botoes.current[i] = el;
                      }}
                      type="button"
                      role="tab"
                      id={`${base}-aba-${a.id}`}
                      aria-selected={sel}
                      aria-controls={`${base}-painel`}
                      tabIndex={sel ? 0 : -1}
                      onClick={() => setAtiva(a.id)}
                      onKeyDown={(e) => aoTeclar(e, i)}
                      className={cn(
                        // tela de toque: alvo de 44 px (WCAG 2.5.5), como nas páginas públicas
                        "relative inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors any-pointer-coarse:min-h-11",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-ink focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                        sel ? "text-gold-foreground" : "text-foreground hover:text-gold-ink",
                      )}
                    >
                      {sel ? (
                        <m.span
                          layoutId={`${base}-pilula`}
                          aria-hidden="true"
                          className="absolute inset-0 rounded-full bg-gold shadow-md shadow-gold/30"
                          transition={{ type: "spring", stiffness: 420, damping: 34 }}
                        />
                      ) : null}
                      {sel && rodando ? (
                        // barra de progresso até a próxima aba (reinicia a cada troca)
                        <m.span
                          key={`${a.id}-progresso`}
                          aria-hidden="true"
                          className="absolute inset-x-4 bottom-1 h-0.5 origin-left rounded-full bg-gold-foreground/50"
                          initial={{ scaleX: 0 }}
                          animate={{ scaleX: 1 }}
                          transition={{ duration: TEMPO_POR_ABA / 1000, ease: "linear" }}
                        />
                      ) : null}
                      <Icone className="relative h-4 w-4" aria-hidden="true" />
                      <span className="relative">{a.rotulo}</span>
                    </button>
                  );
                })}
              </div>
              {/* sempre no HTML (o servidor não sabe da preferência); quem pede menos
                  movimento não tem troca automática, então o CSS esconde o botão */}
              <button
                type="button"
                data-controle-carrossel=""
                onClick={() => {
                  // ao continuar, o mouse está em cima da vitrine: o "segurar" do
                  // hover não pode impedir a volta (só volta a segurar ao reentrar)
                  // (e o foco que está no próprio botão também não)
                  if (pausado) {
                    setMexendo(false);
                    setFocoNoControle(false);
                  }
                  setPausado((p) => !p);
                }}
                aria-label={
                  pausado
                    ? "Continuar a troca automática das abas"
                    : "Pausar a troca automática das abas"
                }
                className="grid h-9 w-9 place-items-center rounded-full border motion-reduce:hidden any-pointer-coarse:h-11 any-pointer-coarse:w-11 border-border bg-card text-foreground transition-colors hover:border-gold-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-ink focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                {pausado ? (
                  <Play className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Pause className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>

            <div
              role="tabpanel"
              id={`${base}-painel`}
              aria-labelledby={`${base}-aba-${aba.id}`}
              // girando sozinho: não anuncia cada troca; parado: anuncia a escolha
              aria-live={rodando ? "off" : "polite"}
              tabIndex={0}
              className="vitrine-grade mt-10 rounded-3xl border border-border p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-ink focus-visible:ring-offset-4 focus-visible:ring-offset-background sm:p-6 lg:px-4 lg:py-10"
            >
              {/* mode="wait": a cena anterior sai inteira antes de a nova entrar */}
              <AnimatePresence mode="wait" initial={false}>
                <CenaDaAba key={aba.id} aba={aba} />
              </AnimatePresence>
            </div>
          </div>
        </MotionConfig>

        <CadaPapel />
        <TresPassos demo={demo} />
      </div>
    </section>
  );
}

type Fio = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  lado: "esquerda" | "direita";
  ordem: number;
};

/** Posição de um elemento relativa à CENA (a grade inteira: palco e cartões usam a
 *  mesma origem; o laço soma até chegar nela), sem contar transformações (a entrada
 *  desloca os cartões com transform; offsetLeft/Top medem o lugar final). */
function posicaoNaCena(el: HTMLElement, cena: HTMLElement) {
  let x = 0;
  let y = 0;
  let atual: HTMLElement | null = el;
  while (atual && atual !== cena) {
    x += atual.offsetLeft;
    y += atual.offsetTop;
    atual = atual.offsetParent as HTMLElement | null;
  }
  return { x, y, w: el.offsetWidth, h: el.offsetHeight };
}

/** Curva suave do cartão até a borda do palco; `dy` acompanha o cartão no hover. */
function caminho(f: Fio, dy: number) {
  const meio = (f.x1 + f.x2) / 2;
  const y1 = f.y1 + dy;
  return `M${f.x1} ${y1} C${meio} ${y1}, ${meio} ${f.y2}, ${f.x2} ${f.y2}`;
}

function CenaDaAba({ aba }: { aba: Aba }) {
  const cena = useRef<HTMLDivElement>(null);
  const palco = useRef<HTMLDivElement>(null);
  const cartoes = useRef(new Map<string, HTMLElement>());
  const [fios, setFios] = useState<Fio[]>([]);
  const [tamanho, setTamanho] = useState({ w: 0, h: 0 });

  const medir = useCallback(() => {
    const raiz = cena.current;
    const centro = palco.current?.firstElementChild as HTMLElement | null;
    // só no desktop o palco fica entre as colunas; no celular os fios somem
    if (!raiz || !centro || !window.matchMedia?.("(min-width: 1024px)").matches) {
      setFios([]);
      return;
    }
    const p = posicaoNaCena(centro, raiz);
    const novos: Fio[] = [];
    for (const lado of ["esquerda", "direita"] as const) {
      const lista = lado === "esquerda" ? aba.esquerda : aba.direita;
      lista.forEach((_, ordem) => {
        const el = cartoes.current.get(`${lado}:${ordem}`);
        if (!el) return;
        const r = posicaoNaCena(el, raiz);
        const x1 = lado === "esquerda" ? r.x + r.w : r.x;
        const y1 = r.y + r.h / 2;
        // chega na borda do palco, espalhado na altura dele (nada de amontoar no meio)
        const x2 = lado === "esquerda" ? p.x : p.x + p.w;
        const y2 = p.y + (p.h * (ordem + 1)) / (lista.length + 1);
        if (Math.abs(x2 - x1) < 8) return;
        novos.push({ x1, y1, x2, y2, lado, ordem });
      });
    }
    setTamanho({ w: raiz.offsetWidth, h: raiz.offsetHeight });
    setFios(novos);
  }, [aba]);

  useEfeitoDeLayout(() => {
    medir();
    const raiz = cena.current;
    if (!raiz || typeof ResizeObserver === "undefined") return;
    // a grade inteira e também o palco: o palco pode mudar de altura (fonte,
    // quebra de linha) sem mudar a altura da grade
    const ro = new ResizeObserver(() => medir());
    ro.observe(raiz);
    const centro = palco.current?.firstElementChild;
    if (centro) ro.observe(centro);
    // e cada cartão: um texto que quebra de linha muda o cartão sem mudar a grade
    for (const el of cartoes.current.values()) ro.observe(el);
    // fonte da web que chega depois reflui tudo: mede de novo
    let vivo = true;
    void document.fonts?.ready.then(() => {
      if (vivo) medir();
    });
    return () => {
      vivo = false;
      ro.disconnect();
    };
  }, [medir]);

  // uma função de ref por cartão, sempre a mesma (sem soltar e religar a cada render)
  // (montadas uma vez por cena, fora da fase de render: nada é escrito em ref no render)
  const refsDosCartoes = useMemo(() => {
    const mapa = new Map<string, (el: HTMLElement | null) => void>();
    for (const lado of ["esquerda", "direita"] as const) {
      const lista = lado === "esquerda" ? aba.esquerda : aba.direita;
      lista.forEach((_, ordem) => {
        const chave = `${lado}:${ordem}`;
        mapa.set(chave, (el: HTMLElement | null) => {
          if (el) cartoes.current.set(chave, el);
          else cartoes.current.delete(chave);
        });
      });
    }
    return mapa;
  }, [aba]);
  const registrar = useCallback(
    (chave: string) => refsDosCartoes.get(chave) ?? (() => undefined),
    [refsDosCartoes],
  );
  const reduzir = useMenosMovimento();
  // cartão levantado pelo hover (y: -3): a ponta do fio sobe junto
  const [levantado, setLevantado] = useState<string | null>(null);

  return (
    <m.div
      ref={cena}
      variants={CENA}
      initial="oculto"
      animate="visivel"
      exit="saindo"
      className="relative grid items-center gap-6 lg:grid-cols-[1fr_minmax(0,26rem)_1fr] lg:gap-x-14"
    >
      {/* fios: atrás de tudo, desenhados depois que os cartões chegam */}
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 hidden h-full w-full overflow-visible lg:block"
        viewBox={`0 0 ${tamanho.w || 1} ${tamanho.h || 1}`}
        preserveAspectRatio="none"
      >
        {fios.map((f) => (
          <g key={`${f.lado}-${f.ordem}`}>
            <m.path
              d={caminho(f, levantado === `${f.lado}:${f.ordem}` ? -3 : 0)}
              fill="none"
              style={{ stroke: "var(--gold-ink)" }}
              strokeOpacity={0.45}
              strokeWidth={1.5}
              strokeLinecap="round"
              // menos movimento: o fio já aparece inteiro, sem se desenhar
              initial={reduzir ? false : { pathLength: 0, opacity: 0 }}
              animate={{ pathLength: 1, opacity: 1 }}
              transition={{
                pathLength: { delay: atrasoDoFio(f.ordem), duration: 0.5, ease: "easeInOut" },
                opacity: { delay: atrasoDoFio(f.ordem), duration: 0.1 },
              }}
            />
          </g>
        ))}
      </svg>

      <m.div
        ref={palco}
        variants={PALCO}
        className="relative order-first lg:order-none lg:col-start-2 lg:row-start-1"
      >
        {aba.palco()}
      </m.div>
      <ColunaCartoes
        cartoes={aba.esquerda}
        lado="esquerda"
        registrar={registrar}
        aoLevantar={setLevantado}
      />
      <ColunaCartoes
        cartoes={aba.direita}
        lado="direita"
        registrar={registrar}
        aoLevantar={setLevantado}
      />
    </m.div>
  );
}

function ColunaCartoes({
  cartoes,
  lado,
  registrar,
  aoLevantar,
}: {
  cartoes: Cartao[];
  lado: "esquerda" | "direita";
  registrar: (chave: string) => (el: HTMLElement | null) => void;
  aoLevantar: (chave: string | null) => void;
}) {
  return (
    <m.ul
      variants={COLUNA}
      className={cn(
        // celular: grade 2x2 abaixo do palco; desktop: uma coluna de cada lado
        "relative grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-1",
        lado === "esquerda" ? "lg:col-start-1 lg:row-start-1" : "lg:col-start-3 lg:row-start-1",
      )}
    >
      {cartoes.map(({ icone: Icone, titulo, texto, selo }, ordem) => (
        <m.li
          key={titulo}
          custom={lado}
          variants={CARTAO}
          className={cn("flex", lado === "esquerda" ? "lg:justify-end" : "lg:justify-start")}
        >
          <m.article
            ref={registrar(`${lado}:${ordem}`)}
            whileHover={{ y: -3 }}
            onHoverStart={() => aoLevantar(`${lado}:${ordem}`)}
            onHoverEnd={() => aoLevantar(null)}
            transition={{ type: "spring", stiffness: 400, damping: 28 }}
            className="w-full rounded-2xl border border-border bg-card p-3 shadow-sm transition-[border-color,box-shadow] hover:border-gold-ink/60 hover:shadow-md sm:p-4 lg:max-w-[17rem]"
          >
            <div className="flex flex-col items-start gap-2 sm:flex-row sm:gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gold/15 text-gold-ink">
                <Icone className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-bold leading-snug">{titulo}</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{texto}</p>
                {selo ? (
                  <span className="mt-2 inline-flex rounded-full bg-status-sucesso-bg px-2 py-0.5 text-[11px] font-semibold text-status-sucesso-fg">
                    {selo}
                  </span>
                ) : null}
              </div>
            </div>
          </m.article>
        </m.li>
      ))}
    </m.ul>
  );
}

/* ----------------------------- palcos (prévias) ----------------------------- */

function Moldura({ endereco, children }: { endereco: string; children: ReactNode }) {
  return (
    <figure className="overflow-hidden rounded-2xl border border-border bg-card shadow-xl shadow-marinho/10">
      <div className="flex items-center gap-1.5 border-b border-border px-3 py-2">
        <span className="h-2.5 w-2.5 rounded-full bg-status-erro/60" aria-hidden="true" />
        <span className="h-2.5 w-2.5 rounded-full bg-status-aviso/60" aria-hidden="true" />
        <span className="h-2.5 w-2.5 rounded-full bg-status-sucesso/60" aria-hidden="true" />
        <span className="ml-2 truncate rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
          {endereco}
        </span>
      </div>
      <div className="p-4">{children}</div>
    </figure>
  );
}

function Balao({ de, children }: { de: "cliente" | "loja"; children: ReactNode }) {
  return (
    <div className={cn("flex", de === "cliente" ? "justify-end" : "justify-start")}>
      <p
        className={cn(
          "max-w-[85%] rounded-2xl px-3 py-2 text-xs leading-relaxed shadow-sm",
          de === "cliente"
            ? "rounded-br-sm bg-status-sucesso-bg text-foreground"
            : "rounded-bl-sm bg-card text-foreground",
        )}
      >
        {/* quem fala, para o leitor de tela (na tela, o lado e a cor dizem isso) */}
        <span className="sr-only">{de === "cliente" ? "Cliente: " : "Loja: "}</span>
        {children}
      </p>
    </div>
  );
}

/** O lembrete automático de verdade (texto de lib/lembrete-texto.ts), no WhatsApp da loja. */
/**
 * Exemplo do lembrete de 24 h, gerado pela MESMA função que o job usa
 * (textoDoLembrete), para a vitrine nunca mostrar texto diferente do enviado.
 * Dados ilustrativos, como o resto da vitrine.
 */
const LEMBRETE_DE_EXEMPLO = textoDoLembrete({
  cliente: "Marina",
  loja: { name: "Studio Bela", latitude: -15.7633, longitude: -48.2789 },
  quando: "amanhã",
  dataHora: "10/12 às 16:30",
  temConta: true,
  origem: MARCA.origem,
  pedirConfirmacao: true,
  linkDoHorario: `${MARCA.origem}/horario#t=exemplo`,
});

function PalcoLembrete() {
  return (
    <figure
      aria-label="Prévia: o lembrete automático do Brizu chegando no WhatsApp do cliente"
      className="mx-auto w-full max-w-[19rem] rounded-[2.2rem] border-[6px] border-marinho bg-marinho shadow-2xl shadow-marinho/30"
    >
      <div className="flex items-center gap-2 rounded-t-[1.7rem] bg-marinho px-4 pb-3 pt-4 text-white">
        <span className="grid h-8 w-8 place-items-center rounded-full bg-gold font-bold text-gold-foreground">
          SB
        </span>
        <div className="leading-tight">
          <strong className="block text-sm">Studio Bela</strong>
          <span className="text-[11px] text-white/70">mensagem automática</span>
        </div>
      </div>
      <div className="space-y-2 rounded-b-[1.7rem] bg-muted px-3 py-4">
        <Balao de="loja">
          <span className="whitespace-pre-line break-all" data-testid="vitrine-lembrete">
            {LEMBRETE_DE_EXEMPLO}
          </span>
        </Balao>
        <Balao de="cliente">Confirmado, obrigada! 💛</Balao>
      </div>
    </figure>
  );
}

const AGENDA = [
  { quem: "Júlia", hora: "09:00", cliente: "Marina S.", servico: "Escova", tom: "aviso" },
  { quem: "Júlia", hora: "10:30", cliente: "Carla M.", servico: "Coloração", tom: "sucesso" },
  {
    quem: "Renata",
    hora: "09:30",
    cliente: "Bianca L.",
    servico: "Design de sobrancelha",
    tom: "sucesso",
  },
  { quem: "Renata", hora: "11:00", cliente: "", servico: "Almoço", tom: "bloqueio" },
  { quem: "Ana", hora: "10:00", cliente: "Lívia R.", servico: "Manicure", tom: "info" },
] as const;

function PalcoAgenda() {
  const colunas = ["Júlia", "Renata", "Ana"];
  return (
    <Moldura endereco={`${MARCA.dominio}/admin/agenda`}>
      <div className="flex items-center justify-between">
        <strong className="text-sm">Terça, 9 de dezembro</strong>
        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
          Dia · Semana · Mês · Por situação
        </span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {colunas.map((nome) => (
          <div key={nome} className="space-y-2">
            <span className="block truncate text-[11px] font-semibold text-muted-foreground">
              {nome}
            </span>
            {AGENDA.filter((a) => a.quem === nome).map((a) => (
              <div
                key={a.hora}
                className={cn(
                  "rounded-lg border-l-4 px-2 py-1.5 text-[11px] leading-tight",
                  a.tom === "bloqueio"
                    ? "faixa-bloqueio border-status-neutro text-muted-foreground"
                    : a.tom === "aviso"
                      ? "border-status-aviso bg-status-aviso-bg"
                      : a.tom === "info"
                        ? "border-status-info bg-status-info-bg"
                        : "border-status-sucesso bg-status-sucesso-bg",
                )}
              >
                <span className="block font-semibold">{a.hora}</span>
                {a.cliente ? <span className="block truncate">{a.cliente}</span> : null}
                <span className="block truncate text-muted-foreground">{a.servico}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2 rounded-lg border border-dashed border-border px-2 py-1.5 text-[11px] text-muted-foreground">
        <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
        Lista de espera: 2 clientes aguardando encaixe
      </div>
    </Moldura>
  );
}

function PalcoSinal() {
  return (
    <Moldura endereco={`${MARCA.dominio}/agendar/studio-bela`}>
      <div className="text-center">
        <span className="inline-flex items-center gap-1 rounded-full bg-status-sucesso-bg px-2 py-0.5 text-[11px] font-semibold text-status-sucesso-fg">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          Horário reservado
        </span>
        <p className="mt-3 text-sm font-semibold">Coloração com a Carla</p>
        <p className="text-xs text-muted-foreground">Sexta, 12/12 às 14h</p>
        <div
          aria-hidden="true"
          className="mx-auto mt-4 grid h-28 w-28 grid-cols-6 gap-1 rounded-xl border border-border bg-background p-2"
        >
          {Array.from({ length: 36 }, (_, i) => (
            <span
              key={i}
              className={cn(
                "rounded-[2px]",
                (i * 7 + i * i) % 3 === 0 ? "bg-marinho" : "bg-transparent",
              )}
            />
          ))}
        </div>
        <p className="mt-3 text-xs text-muted-foreground">Sinal para confirmar</p>
        <p className="font-display text-2xl font-black text-gold-ink">R$ 30,00</p>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs font-semibold">
          <span className="rounded-lg bg-marinho px-2 py-2 text-white">Pagar com Pix</span>
          <span className="rounded-lg border border-border px-2 py-2">Cartão</span>
        </div>
      </div>
    </Moldura>
  );
}

function PalcoCaixa() {
  const itens = [
    { nome: "Corte feminino", quem: "Júlia", valor: "R$ 90,00" },
    { nome: "Hidratação", quem: "Júlia", valor: "R$ 60,00" },
    { nome: "Máscara capilar", quem: "produto", valor: "R$ 45,00" },
  ];
  return (
    <Moldura endereco={`${MARCA.dominio}/admin/caixa`}>
      <div className="flex items-center justify-between">
        <strong className="text-sm">Comanda · Paula R.</strong>
        <span className="rounded-full bg-status-info-bg px-2 py-0.5 text-[11px] font-semibold text-status-info-fg">
          Aberta
        </span>
      </div>
      <ul className="mt-3 divide-y divide-border text-xs">
        {itens.map((i) => (
          <li key={i.nome} className="flex items-center justify-between py-2">
            <span>
              <span className="block font-medium">{i.nome}</span>
              <span className="text-[11px] text-muted-foreground">{i.quem}</span>
            </span>
            <span className="font-semibold tabular-nums">{i.valor}</span>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex items-center justify-between border-t border-border pt-2">
        <span className="text-sm font-semibold">Total</span>
        <span className="font-display text-xl font-black text-gold-ink tabular-nums">
          R$ 195,00
        </span>
      </div>
      <div className="mt-3 rounded-lg bg-muted px-3 py-2 text-[11px] text-muted-foreground">
        Comissão da Júlia neste atendimento entra no fechamento do mês.
      </div>
    </Moldura>
  );
}

function PalcoMarketplace() {
  return (
    <Moldura endereco={`${MARCA.dominio}/sou-cliente?q=manicure`}>
      <div className="flex items-center gap-2 rounded-full border border-border px-3 py-1.5 text-xs text-muted-foreground">
        <Search className="h-3.5 w-3.5" aria-hidden="true" />
        manicure perto de mim
      </div>
      <ul className="mt-3 space-y-2">
        {[
          { nome: "Studio Bela Forma", nota: "4,9", lugar: "Asa Norte · 1,2 km" },
          { nome: "Espaço Unha & Arte", nota: "4,8", lugar: "Asa Sul · 2,6 km" },
        ].map((l, i) => (
          <li
            key={l.nome}
            className={cn(
              "flex items-center gap-3 rounded-xl border p-2",
              i === 0 ? "border-gold-ink bg-gold/10" : "border-border",
            )}
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-marinho font-bold text-white">
              {l.nome[0]}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{l.nome}</span>
              <span className="block text-[11px] text-muted-foreground">
                ★ {l.nota} · {l.lugar}
              </span>
            </span>
            <span className="rounded-full bg-gold px-2.5 py-1 text-[11px] font-semibold text-gold-foreground">
              Agendar
            </span>
          </li>
        ))}
      </ul>
    </Moldura>
  );
}

/* ------------------------------ cada papel, sua tela ------------------------------ */

const PAPEIS = [
  {
    icone: Store,
    // termo neutro: "a dona" soava como produto só para mulheres
    papel: "Quem gerencia",
    texto: "Agenda da equipe, caixa, comissões e relatórios do negócio num painel só.",
  },
  {
    icone: Users,
    papel: "Profissionais",
    texto: "A própria agenda do dia, a clientela e os próximos atendimentos, no celular.",
  },
  {
    icone: Heart,
    papel: "Clientes",
    texto:
      "Agendam pelo link da loja ou pelo Brizu, e recebem a confirmação e o lembrete no WhatsApp.",
  },
];

function CadaPapel() {
  return (
    <div className="mt-20">
      <h3 className="text-center font-display text-2xl font-black sm:text-3xl">
        Cada um vê o que precisa
      </h3>
      <ul className="mt-6 grid gap-4 md:grid-cols-3">
        {PAPEIS.map(({ icone: Icone, papel, texto }) => (
          <li key={papel} className="rounded-2xl border border-border bg-card p-5">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-marinho text-white">
              <Icone className="h-5 w-5" aria-hidden="true" />
            </span>
            <h4 className="mt-3 font-bold">{papel}</h4>
            <p className="mt-1 text-sm text-muted-foreground">{texto}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------------------------- 3 passos ---------------------------------- */

const PASSOS_NEGOCIO = [
  { titulo: "Crie sua conta", texto: "Nome do negócio, endereço e horário de funcionamento." },
  { titulo: "Monte serviços e equipe", texto: "Preços, duração, profissionais e comissões." },
  {
    titulo: "Compartilhe seu link",
    texto: `Divulgue ${MARCA.dominio}/seu-negocio e acompanhe tudo pelo painel.`,
  },
];

function TresPassos({ demo }: { demo: string }) {
  return (
    <div className="mt-20 rounded-3xl bg-marinho px-6 py-10 text-white sm:px-10">
      <h3 className="font-display text-2xl font-black sm:text-3xl">Comece em 3 passos</h3>
      <ol className="mt-6 grid gap-4 md:grid-cols-3">
        {PASSOS_NEGOCIO.map((p, i) => (
          <li key={p.titulo} className="rounded-2xl bg-white/5 p-5">
            <span className="grid h-9 w-9 place-items-center rounded-full bg-gold font-bold text-gold-foreground">
              {i + 1}
            </span>
            <h4 className="mt-3 font-bold">{p.titulo}</h4>
            <p className="mt-1 text-sm text-white/90">{p.texto}</p>
          </li>
        ))}
      </ol>
      <div className="mt-8 flex flex-wrap gap-3">
        <Button asChild size="lg" className="bg-gold text-gold-foreground hover:bg-gold/90">
          <Link to="/login" search={{ cadastro: true }}>
            Testar grátis por {TRIAL_LABEL}
          </Link>
        </Button>
        <Button
          asChild
          size="lg"
          variant="outline"
          className="border-white/30 bg-transparent text-white hover:bg-white/10 hover:text-white"
        >
          <a href={demo} target="_blank" rel="noopener noreferrer">
            <MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />
            Agendar uma demonstração
          </a>
        </Button>
      </div>
      <p className="mt-3 text-sm font-semibold text-white">Sem cartão de crédito para começar</p>
    </div>
  );
}
