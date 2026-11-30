import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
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
  PieChart,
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
import { TRIAL_LABEL } from "@/lib/billing/trial";
import { MARCA } from "@/lib/marca";
import { cn } from "@/lib/utils";

/**
 * Vitrine do sistema na home: abas que trocam o "palco" (uma prévia do produto) e
 * cartões laterais ligados a ele por fios animados.
 *
 * REGRA DE HONESTIDADE: só entra aqui o que o Brizu faz hoje (conferido no código
 * em 2026-11-30): Sofia agendando no WhatsApp, lembrete automático
 * (hooks/barber-reminders), pedido de avaliação depois do atendimento
 * (hooks/review-requests, na página da própria loja), oportunidades da Sofia
 * (quem sumiu, aniversário), sinal via Pix ou cartão contra falta (meios ligados
 * na subconta: quest/cobranca-cliente.server.ts), estorno pelo painel, busca por
 * cidade e por proximidade (catalogo-perto.functions.ts, lib/geo.ts), papéis da
 * equipe (member_role: dona, admin, gerente, recepção, profissional), metas e estoque,
 * agenda por profissional com arrastar e soltar, kanban, lista de espera e
 * bloqueios, e as funções de todo plano pago (src/data/planos.ts). Nada de "24h",
 * cashback, clube ou várias lojas enquanto não forem conferidos na tela.
 *
 * Movimento: os fios e a entrada do palco são CSS (styles.css, .vitrine-*); quem
 * pede menos movimento vê tudo parado (regra global de prefers-reduced-motion).
 */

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
    id: "sofia",
    rotulo: "Sofia no WhatsApp",
    icone: MessageCircle,
    palco: () => <PalcoSofia />,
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
        icone: Heart,
        titulo: "Quem sumiu e quem faz aniversário",
        texto: "A Sofia aponta os clientes para chamar de volta e as datas especiais.",
        selo: "Sofia avisa",
      },
    ],
    direita: [
      {
        icone: CalendarClock,
        titulo: "Agenda conversando",
        texto: "Ela mostra os horários livres e marca na sua agenda, sem você digitar.",
        selo: "Na conversa",
      },
      {
        icone: Wallet,
        titulo: "Confirma na hora",
        texto: "A Sofia confirma o horário ali mesmo, na conversa.",
        selo: "Na conversa",
      },
      {
        icone: Hand,
        titulo: "Você assume quando quiser",
        texto: "Um clique passa a conversa para o atendimento humano da equipe.",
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
        titulo: "Kanban do atendimento",
        texto: "Aguardando, confirmado, chegou, finalizado: cada um na sua coluna.",
        selo: "Por status",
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
        texto: "Perfis de acesso por função: recepção, profissional, gerente, dona.",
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

export function VitrineSistema({ className }: { className?: string }) {
  const [ativa, setAtiva] = useState(ABAS[0]!.id);
  const base = useId();
  const botoes = useRef<Array<HTMLButtonElement | null>>([]);
  const aba = ABAS.find((a) => a.id === ativa) ?? ABAS[0]!;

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

        {/* abas: quebram linha no celular (sem rolagem lateral), centradas no desktop */}
        <div
          role="tablist"
          aria-label="Partes do sistema"
          className="mt-8 flex flex-wrap justify-center gap-2"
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
                  "inline-flex shrink-0 items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-ink focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  sel
                    ? "border-transparent bg-gold text-gold-foreground shadow-md shadow-gold/30"
                    : "border-border bg-card text-foreground hover:border-gold-ink",
                )}
              >
                <Icone className="h-4 w-4" aria-hidden="true" />
                {a.rotulo}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={`${base}-painel`}
          aria-labelledby={`${base}-aba-${aba.id}`}
          tabIndex={0}
          className="mt-10 grid items-center gap-6 rounded-3xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-ink focus-visible:ring-offset-4 focus-visible:ring-offset-background lg:grid-cols-[1fr_minmax(0,26rem)_1fr] lg:gap-0"
        >
          {/* key troca o conteúdo inteiro e reinicia a entrada */}
          <div
            key={`${aba.id}-palco`}
            className="vitrine-entra order-first lg:order-none lg:col-start-2 lg:row-start-1"
          >
            {aba.palco()}
          </div>
          <ColunaCartoes key={`${aba.id}-e`} cartoes={aba.esquerda} lado="esquerda" />
          <ColunaCartoes key={`${aba.id}-d`} cartoes={aba.direita} lado="direita" />
        </div>

        <CadaPapel />
        <TresPassos demo={demo} />
      </div>
    </section>
  );
}

function ColunaCartoes({ cartoes, lado }: { cartoes: Cartao[]; lado: "esquerda" | "direita" }) {
  return (
    <ul
      className={cn(
        "grid gap-4 sm:grid-cols-2 lg:grid-cols-1",
        lado === "esquerda" ? "lg:col-start-1 lg:row-start-1" : "lg:col-start-3 lg:row-start-1",
      )}
    >
      {cartoes.map(({ icone: Icone, titulo, texto, selo }, i) => (
        <li
          key={titulo}
          className={cn(
            "vitrine-entra relative flex",
            lado === "esquerda" ? "lg:justify-end" : "lg:justify-start",
          )}
          style={{ animationDelay: `${120 + i * 90}ms` }}
        >
          {/* fio até o palco (só no desktop, onde o palco fica ao lado) */}
          <span
            aria-hidden="true"
            className={cn(
              "vitrine-fio absolute top-1/2 hidden w-10 lg:block",
              lado === "esquerda" ? "-right-10" : "-left-10 vitrine-fio-inverso",
            )}
          />
          <article className="w-full rounded-2xl border border-border bg-card p-4 shadow-sm lg:max-w-[17rem]">
            <div className="flex items-start gap-3">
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
          </article>
        </li>
      ))}
    </ul>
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

function Balao({ de, children }: { de: "cliente" | "sofia"; children: ReactNode }) {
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
        <span className="sr-only">{de === "cliente" ? "Cliente: " : "Sofia: "}</span>
        {children}
      </p>
    </div>
  );
}

function PalcoSofia() {
  return (
    <figure
      aria-label="Prévia: a Sofia agendando uma escova pelo WhatsApp"
      className="mx-auto w-full max-w-[19rem] rounded-[2.2rem] border-[6px] border-marinho bg-marinho shadow-2xl shadow-marinho/30"
    >
      <div className="flex items-center gap-2 rounded-t-[1.7rem] bg-marinho px-4 pb-3 pt-4 text-white">
        <span className="grid h-8 w-8 place-items-center rounded-full bg-gold font-bold text-gold-foreground">
          S
        </span>
        <div className="leading-tight">
          <strong className="block text-sm">Sofia · Studio Bela</strong>
          <span className="text-[11px] text-white/70">respondendo agora</span>
        </div>
      </div>
      <div className="space-y-2 rounded-b-[1.7rem] bg-muted px-3 py-4">
        <Balao de="cliente">Oi! Tem horário amanhã à tarde pra escova?</Balao>
        <Balao de="sofia">
          Tenho sim! Com a Júlia às <strong>14h</strong> ou às <strong>16h30</strong>. Qual fica
          melhor?
        </Balao>
        <Balao de="cliente">16h30 🙌</Balao>
        <Balao de="sofia">
          Prontinho: escova com a Júlia <strong>amanhã às 16h30</strong>. Te lembro antes, tá? 💛
        </Balao>
        <div className="flex justify-start" aria-hidden="true">
          <span className="vitrine-digitando rounded-2xl rounded-bl-sm bg-card px-3 py-2">
            <i />
            <i />
            <i />
          </span>
        </div>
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
          Dia · Semana · Mês · Kanban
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
    papel: "A dona",
    texto: "Agenda da equipe, caixa, comissões e relatórios do negócio num painel só.",
  },
  {
    icone: Users,
    papel: "O profissional",
    texto: "A própria agenda do dia, os clientes e os próximos atendimentos, no celular.",
  },
  {
    icone: Heart,
    papel: "O cliente",
    texto: "Agenda pelo link, pelo Brizu ou pela Sofia no WhatsApp, e o Brizu envia o lembrete.",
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
