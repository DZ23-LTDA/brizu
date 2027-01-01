import { encerrado, ocupaHorario } from "@/lib/estados-agendamento";
import { precoDoAtendimento } from "@/lib/agenda/valor-do-servico";
import { primeiroHorarioLivre } from "@/lib/agenda/primeiro-horario-livre";
import {
  dataValida,
  diaDaSemana,
  diaNaLoja,
  hojeNaLoja,
  inicioDoMes,
  inicioDoMesSeguinte,
  instanteNaLoja,
  somarDias,
  relogioDaLoja,
} from "@/lib/shop-clock";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { fetchEntitlements } from "@/lib/financeiro/entitlements";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import {
  MENSAGEM_SESSAO_EXPIRADA,
  MENSAGEM_TENTE_DE_NOVO,
  argumentosDoVisto,
  avisoDoMover,
  erroDeImpasse,
  mensagemDoMover,
  type RespostaMover,
  type VistoNaTela,
} from "@/lib/agenda-acoes";
import { EsqueletoDaAgenda } from "@/components/agenda/esqueleto-da-agenda";
import {
  ConfirmarConflitoGoogle,
  type MotivoDoAviso,
} from "@/components/agenda/confirmar-conflito-google";
import { ObservacaoDoCliente } from "@/components/agenda/observacao-do-cliente";
import { useObservacoesDoCliente } from "@/hooks/use-observacoes-do-cliente";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import { QrDoCheckin } from "@/components/agenda/qr-do-checkin";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useGerenciaDaLoja } from "@/hooks/use-gerencia-da-loja";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  CanceladoPeloCliente,
  PresencaDoCliente,
  RemarcadoPeloCliente,
} from "@/components/agenda/presenca-do-cliente";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { formatMoney, formatTimeBR } from "@/lib/comum/format";
import type { AppointmentStatus } from "@/integrations/supabase/types-helpers";
import { getStatusDef, toUiStatus, type UiAppointmentStatus } from "@/lib/appointment-status";
import { sendPostServiceSurvey } from "@/lib/barber-notifications.functions";
import {
  cancelarComDevolucao,
  type RespostaDoCancelamento,
  type Devolucao,
  avisarComandaAberta,
} from "@/lib/financeiro/devolver-no-cancelamento";
import { applyCancellationPolicy } from "@/lib/financeiro/revenue-protection.functions";
import {
  MENSAGEM_FALTA_SEM_CONFIRMACAO,
  marcarFalta,
  mensagemDaFaltaRegistrada,
} from "@/lib/marcar-falta";
import {
  MENSAGEM_PROFISSIONAL_AUSENTE,
  MENSAGEM_SO_A_DONA_CANCELA,
  MENSAGEM_CLIENTE_JA_CHEGOU,
  MENSAGEM_LOJA_SOMENTE_LEITURA,
} from "@/lib/loja/loja-somente-leitura";
import { FaltasSemRegistro } from "@/components/agenda/faltas-sem-registro";
import { DesfazerFalta } from "@/components/agenda/desfazer-falta";
import { DesfazerChegada } from "@/components/agenda/desfazer-chegada";
import { RemarcarAtendimento } from "@/components/agenda/remarcar-atendimento";
import { TrocarServico } from "@/components/agenda/trocar-servico";
import { RepetirAtendimento } from "@/components/agenda/repetir-atendimento";
import { FixarValorFinal } from "@/components/agenda/fixar-valor-final";
import type { AlvoDoValorFinal } from "@/lib/agenda/valor-final";
import { AdiantarConclusao, type AlvoDoAdiantar } from "@/components/agenda/adiantar-conclusao";
import { ConfirmarFalta, type AlvoDaFalta } from "@/components/agenda/confirmar-falta";
import { TEXTOS_DO_PAGO } from "@/lib/financeiro/pago-no-cancelamento";
import { HistoricoDoAtendimento } from "@/components/agenda/historico-do-atendimento";
import { AcoesDoAtendimento } from "@/components/agenda/acoes-do-atendimento";
import { AtendidoDoHorario } from "@/components/agenda/atendido-do-horario";
import { AbrirComanda } from "@/components/comandas/abrir-comanda";
import { useRegistrarChegada } from "@/hooks/use-registrar-chegada";
import { WeekView, type WeekAppt } from "@/components/agenda/week-view";
import { quemNoHorario } from "@/components/agenda/quem-no-horario";
import { useWeekStart } from "@/components/agenda/use-week-start";
import { ListaDoDia } from "@/components/agenda/lista-do-dia";
import { MonthView } from "@/components/agenda/month-view";
import { SemanaEmLista } from "@/components/agenda/semana-em-lista";
import { BarraDoDia } from "@/components/agenda/barra-do-dia";
import { SeletorDeProfissional } from "@/components/agenda/seletor-de-profissional";
import { useCelular } from "@/hooks/use-celular";
import { lerTodasAsPaginas, type RespostaDaPagina } from "@/lib/comum/leitura-paginada";
import { Ausencias } from "@/components/agenda/ausencias";
import { BlocksPanel } from "@/components/agenda/blocks-panel";
import { bloqueioNoDia } from "@/lib/agenda/bloqueio";
import { listScheduleBlocks } from "@/lib/agenda-v2.functions";
import { TimelineDay, type TimelineAppt } from "@/components/agenda/timeline-day";
import {
  computeDayHours,
  comEspeciais,
  computeWeekHours,
  diaTemExpediente,
} from "@/lib/agenda/expediente/business-hours";
import { especiaisDoBanco, type DiaEspecial } from "@/lib/agenda/motor/tempo-da-loja";

import { FichaDoClienteDialog } from "@/components/admin/ficha-do-cliente-dialog";
import { HorarioDoAviso } from "@/components/agenda/horario-do-aviso";
import { lerHorarioDoAviso } from "@/lib/loja/link-para-a-tela";
import { AgendaSidePanel } from "@/components/agenda/agenda-side-panel";
import { LegendaDaAgenda } from "@/components/agenda/legenda-da-agenda";
import { QuickBookingDialog } from "@/components/agenda/quick-booking-dialog";
import { useAppointmentsRealtime } from "@/hooks/use-appointments-realtime";
import { setAppointmentStatusServer } from "@/lib/financeiro/consumption.functions";
import { EscolhaDoValor } from "@/components/agenda/escolha-do-valor";
import {
  argumentosDaEscolha,
  type EscolhaDoValor as Escolha,
  type TrocaDeValor,
} from "@/lib/agenda/troca-de-valor";
import { PagamentoDoAgendamento } from "@/components/agenda/pagamento-do-agendamento";
import { ComprovanteDaEquipe } from "@/components/agenda/comprovante-da-equipe";
import { SessaoDaEquipe } from "@/components/agenda/sessao-da-equipe";
import { PedidoDeAvaliacao } from "@/components/agenda/pedido-de-avaliacao";
import { RetornoSugerido } from "@/components/agenda/retorno-sugerido";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * Um movimento da grade do Dia, guardado para repetir depois de um aviso (agenda do
 * Google ou fora do expediente).
 */
type PedidoDeMover = {
  apptId: string;
  targetProf: string;
  inicio: string;
  loja: string;
  /** número do arraste: só o mais recente pode abrir (e confirmar) o aviso */
  tentativa: number;
  /** os avisos que a equipe já confirmou para ESTE movimento */
  confirmados: Record<MotivoDoAviso, boolean>;
  /** o valor que a equipe escolheu, quando o novo profissional cobra ou demora diferente */
  valor?: Escolha;
  visto: VistoNaTela;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/_authenticated/admin/agenda")({
  // atalhos de outras telas: o telefone do alerta humano, a aba dos bloqueios e um atendimento no dia dele
  validateSearch: (
    s: Record<string, unknown>,
  ): {
    phone?: string;
    aba?: "bloqueios";
    dia?: string;
    atendimento?: string;
    aviso?: string;
  } => ({
    // o horário de um aviso recebido no aparelho (HorarioDoAviso)
    ...(lerHorarioDoAviso(s.aviso) ? { aviso: String(s.aviso) } : {}),
    // só o que parece telefone: o resto do endereço não entra no cadastro
    ...(/^\+?\d{8,15}$/.test(String(s.phone ?? "")) ? { phone: String(s.phone) } : {}),
    ...(s.aba === "bloqueios" ? { aba: "bloqueios" as const } : {}),
    // o atendimento só vale com o dia dele: sem o dia, a tela não sabe onde procurar
    ...(dataValida(String(s.dia ?? ""))
      ? {
          dia: String(s.dia),
          ...(UUID.test(String(s.atendimento ?? "")) ? { atendimento: String(s.atendimento) } : {}),
        }
      : {}),
  }),
  pendingComponent: () => (
    <div className="p-8 space-y-4">
      <div className="flex justify-between items-center">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
        <div className="h-10 w-32 bg-muted animate-pulse rounded" />
      </div>
      <div className="h-[500px] w-full bg-muted animate-pulse rounded" />
    </div>
  ),
  component: AgendaPage,
});

type Row = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: AppointmentStatus;
  price: number;
  preco_a_confirmar: boolean;
  professional_id: string | null;
  /** chegada registrada (check-in): a gerência pode desfazer, com motivo */
  checked_in_at: string | null;
  /** o cliente respondeu ao lembrete que vem (não é o status da loja) */
  rescheduled_at?: string | null;
  rescheduled_by?: string | null;
  client_confirmed_at?: string | null;
  /** quando o pedido de avaliação foi marcado (enviado ou de entrega incerta) */
  survey_sent_at?: string | null;
  reminder_24h_sent_at?: string | null;
  reminder_2h_sent_at?: string | null;
  cancelled_at?: string | null;
  cancellation_reason?: string | null;
  /** já é série (pai ou repetição): não se repete de novo */
  recurrence_rule?: string | null;
  /** R61: quem é atendido, quando não é o dono da ficha, e a confirmação de quem agendou */
  atendido_nome?: string | null;
  atendido_declaracao_em?: string | null;
  professional: { name: string } | null;
  service: { id?: string; name: string } | null;
  client: {
    id?: string;
    name: string;
    phone: string;
    /** observação da equipe na ficha: sinal no cartão, texto só no detalhe */
    observacao?: { texto: string } | null;
    birthday?: string | null;
    total_completed?: number | null;
    ultima_visita?: Array<{
      starts_at: string;
      status?: string | null;
      shop_id?: string | null;
    }> | null;
  } | null;
};

type LinhaComContato = {
  client?: { id?: string; phone?: string; birthday?: string | null } | null;
};

/**
 * 3661: junta telefone e aniversário às linhas pela função de contato (até 50 ids por chamada,
 * da própria loja, com teto e registro). Contato indisponível (teto ou falha) não derruba a agenda:
 * os cartões ficam sem telefone e o selo de aniversário some, mas a grade abre.
 */
async function anexarContatos<T extends LinhaComContato>(
  cliente: typeof supabase,
  shopId: string,
  linhas: T[],
): Promise<T[]> {
  const ids = Array.from(
    new Set(linhas.map((l) => l.client?.id).filter((id): id is string => Boolean(id))),
  );
  if (ids.length === 0) return linhas;
  const contato = new Map<string, { phone?: string; birthday?: string | null }>();
  const lotes: string[][] = [];
  for (let i = 0; i < ids.length; i += 50) lotes.push(ids.slice(i, i + 50));
  // lotes em paralelo (até 50 ids cada): a agenda de um dia cheio não espera um lote atrás do outro
  const respostas = (await Promise.all(
    lotes.map((lote) => cliente.rpc("brizu_contatos_das_fichas", { _shop_id: shopId, _ids: lote })),
  )) as unknown as Array<{
    data: Array<{ id: string; phone: string; birthday: string | null }> | null;
    error: { message: string } | null;
  }>;
  for (const { data, error } of respostas) {
    // lote indisponível (teto ou falha): mantém os demais, a grade abre sem esse contato
    if (error || !data) continue;
    for (const c of data) contato.set(c.id, { phone: c.phone, birthday: c.birthday });
  }
  for (const l of linhas) {
    const id = l.client?.id;
    const c = id ? contato.get(id) : undefined;
    if (l.client && c) {
      l.client.phone = c.phone;
      l.client.birthday = c.birthday ?? null;
    }
  }
  return linhas;
}

/** Quais destes clientes têm clube ativo nesta loja (migração 20261124001720). */
function lerClientesComClube(shopId: string, clientIds: string[]) {
  return supabase.rpc("brizu_clientes_com_clube", { _shop_id: shopId, _client_ids: clientIds });
}
/** lista vazia estável (não dispara efeitos que dependem de rows) */
const SEM_LINHAS: Row[] = [];
const SEM_BLOQUEIOS: Awaited<ReturnType<typeof listScheduleBlocks>> = [];
const SEM_PROFISSIONAIS: Array<{ id: string; name: string }> = [];
const SEM_ESPECIAIS: DiaEspecial[] = [];
const SEM_EXPEDIENTE: Array<{
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  closed: boolean;
  break_start: string | null;
  break_end: string | null;
}> = [];
// "Por situação" (B3 4.3, F8): uma coluna por situação da tela, com Chegou
// (confirmado ou aguardando com check-in, toUiStatus) e Cancelado
// os nomes vêm de src/lib/appointment-status.ts, os mesmos do Dia, da Semana e de Hoje
const KANBAN_COLUMNS: { status: UiAppointmentStatus; label: string }[] = (
  ["pending", "confirmed", "arrived", "completed", "no_show", "canceled"] as const
).map((status) => ({ status, label: getStatusDef(status).label }));

/** A gravação não respondeu: não se sabe o que valeu, então o detalhe fica aberto. */
const SEM_RESPOSTA: RespostaDoCancelamento = { ok: false };

function AgendaPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  // desfazer falta e desfazer chegada: só a gerência (brizu_desfazer_falta e
  // brizu_desfazer_chegada conferem brizu_gerencia_da_loja); a recepção não vê os botões
  const gerencia = useGerenciaDaLoja(shop?.id);
  const [view, setView] = useState<"lista" | "day" | "week" | "kanban" | "mes" | "blocks">("day");
  // celular: a Agenda abre na Lista do dia (a grade de colunas pede rolagem lateral);
  // o seletor de profissional vale para a Lista, a Semana em lista e o Dia
  const celular = useCelular();
  const [profissionalDoCelular, setProfissionalDoCelular] = useState<string | null>(null);
  const abriuNaLista = useRef(false);
  // a pessoa já tocou numa aba: abrir na Lista depois da hidratação não pode desfazer a escolha
  const escolheuAba = useRef(false);
  // bloqueios, profissionais e expediente: só valem para a loja que os carregou
  // (no render da troca de loja, antes do efeito limpar, a grade sai vazia)
  const [lojaDosBlocos, setLojaDosBlocos] = useState<string | null>(null);
  const blocosValem = lojaDosBlocos === (shop?.id ?? null);
  const [blocksLidos, setBlocks] = useState<Awaited<ReturnType<typeof listScheduleBlocks>>>([]);
  const [profissionaisLidos, setProfessionals] = useState<Array<{ id: string; name: string }>>([]);
  const [especiaisLidos, setDiasEspeciais] = useState<DiaEspecial[]>([]);
  const [expedienteLido, setBusinessHours] = useState<
    Array<{
      weekday: number;
      opens_at: string | null;
      closes_at: string | null;
      closed: boolean;
      break_start: string | null;
      break_end: string | null;
    }>
  >([]);
  const blocks = blocosValem ? blocksLidos : SEM_BLOQUEIOS;
  const professionals = blocosValem ? profissionaisLidos : SEM_PROFISSIONAIS;
  const businessHours = blocosValem ? expedienteLido : SEM_EXPEDIENTE;
  const diasEspeciais = blocosValem ? especiaisLidos : SEM_ESPECIAIS;
  // o plano da loja inclui o clube de assinatura? (selo de assinante no cartão)
  // plano e clientes com clube ficam AMARRADOS à loja em que foram lidos: um
  // render no meio da troca de loja nunca usa o que veio da loja anterior
  const [clubeDaLoja, setClubeDaLoja] = useState<{ loja: string | null; ligado: boolean }>({
    loja: null,
    ligado: false,
  });
  const clubeLigado = clubeDaLoja.loja === (shop?.id ?? null) && clubeDaLoja.ligado;
  const [clubeLido, setClubeLido] = useState<{ loja: string | null; ids: Set<string> }>(() => ({
    loja: null,
    ids: new Set(),
  }));
  const clientesComClube =
    clubeLido.loja === (shop?.id ?? null) ? clubeLido.ids : new Set<string>();
  const blocksFn = useServerFn(listScheduleBlocks);
  // hoje no relógio da loja (UTC já é o dia seguinte depois das 21h em Brasília)
  const fuso = relogioDaLoja(shop);
  const hoje = hojeNaLoja(new Date(), fuso);
  const [date, setDate] = useState<string>(hoje);
  // o dia que a visão de Dia mostra, normalizado UMA vez (data inválida = hoje
  // na loja): consulta, grade, bloqueios, arraste e reserva usam o mesmo
  const diaExibido = dataValida(date) ? date : hoje;
  const week = useWeekStart(fuso);
  // o dia que a Semana já acompanhou: ela só vai para a semana do dia escolhido
  // quando o dia mudou (as setas e o "Hoje" da Semana não são desfeitos na volta)
  const [diaDaSemanaSincronizada, setDiaDaSemanaSincronizada] = useState<string>(hoje);
  // o fuso chega com a loja (ou muda com ela): quem estava em "hoje" continua em hoje, agora pelo
  // relógio da loja; o dia escolhido à mão não se mexe
  const [fusoLido, setFusoLido] = useState(fuso);
  if (fuso !== fusoLido) {
    const hojeAntes = hojeNaLoja(new Date(), fusoLido);
    setFusoLido(fuso);
    if (date === hojeAntes) setDate(hoje);
    if (diaDaSemanaSincronizada === hojeAntes) setDiaDaSemanaSincronizada(hoje);
  }
  // agendamentos AMARRADOS à loja em que foram lidos: no render da troca de loja
  // (antes de qualquer efeito limpar o estado) a grade já não mostra a anterior
  const [linhasLidas, setLinhasLidas] = useState<{
    loja: string | null;
    rows: Row[];
    dia?: string;
  }>({
    loja: null,
    rows: SEM_LINHAS,
  });
  const rows = linhasLidas.loja === (shop?.id ?? null) ? linhasLidas.rows : SEM_LINHAS;
  // loja cujos agendamentos não carregaram (vale só para a loja em vigor)
  const [erroAgenda, setErroAgenda] = useState<string | null>(null);
  const agendaFalhou = erroAgenda !== null && erroAgenda === (shop?.id ?? null);
  // loja cujos profissionais e expediente já foram lidos (a lista é limpa antes de ler)
  const [cadastroLidoDe, setCadastroLidoDe] = useState<string | null>(null);
  // profissionais ou expediente que não carregaram: "Novo" não pode dizer
  // "cadastre um profissional" nem a grade cair no horário padrão calada
  const [erroCadastro, setErroCadastro] = useState<{
    loja: string;
    profissionais: boolean;
    expediente: boolean;
    bloqueios: boolean;
    especiais: boolean;
  } | null>(null);
  const cadastroFalhou =
    erroCadastro !== null && erroCadastro.loja === (shop?.id ?? null) ? erroCadastro : null;
  const [loading, setLoading] = useState(true);
  const [selectedAppointmentId, setSelectedAppointmentId] = useState<string | null>(null);
  // trocar de celular para desktop (girar o aparelho) com o detalhe aberto troca a folha pela caixa: o
  // foco que voltaria ao cartão se perderia; o detalhe fecha e o cartão segue ali para abrir de novo
  const celularDoDetalhe = useRef(celular);
  useEffect(() => {
    if (celularDoDetalhe.current === celular) return;
    celularDoDetalhe.current = celular;
    setSelectedAppointmentId(null);
  }, [celular]);
  const [bookingOpen, setBookingOpen] = useState(false);
  const atalho = Route.useSearch();
  const navegar = useNavigate();
  // trocou de loja: fecha o agendamento rápido e o detalhe abertos, que guardam
  // profissional/horário/agendamento da loja anterior
  const [lojaDosDialogos, setLojaDosDialogos] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDosDialogos) {
    setLojaDosDialogos(shop?.id ?? null);
    setBookingOpen(false);
    setSelectedAppointmentId(null);
  }
  const mountedRef = useRef(false);
  const raizRef = useRef<HTMLDivElement>(null);
  // atendimento que acabou de mudar de situação: quando a releitura chegar, o foco
  // volta ao cartão dele (WCAG 2.4.3), porque o botão usado deixa de existir
  const focoAposAcaoRef = useRef<string | null>(null);
  // loja em vigor AGORA (não a do render que começou a ação): conferida entre os
  // passos assíncronos de uma mutação
  const lojaVivaRef = useRef<string | null>(shop?.id ?? null);
  lojaVivaRef.current = shop?.id ?? null;
  // movimento que pede a confirmação de um aviso (agenda do Google, fora do
  // expediente ou intervalo do pacote): a equipe decide
  const [moverAviso, setMoverAviso] = useState<{
    p: PedidoDeMover;
    motivo: MotivoDoAviso;
    detalhe?: string;
  } | null>(null);
  // troca de profissional com outro valor ou duração: a equipe escolhe
  const [escolhaDoValor, setEscolhaDoValor] = useState<{
    p: PedidoDeMover;
    troca: TrocaDeValor;
  } | null>(null);
  // conta os arrastes (ver PedidoDeMover.tentativa)
  const tentativaDeMoverRef = useRef(0);
  // trocar de loja esquece o aviso pendente (a repetição também confere a loja)
  useEffect(() => {
    setMoverAviso(null);
    setEscolhaDoValor(null);
  }, [shop?.id]);
  const appointmentsLoadVersionRef = useRef(0);
  const blocksLoadVersionRef = useRef(0);
  const clubeLoadVersionRef = useRef(0);
  const lojaCarregadaRef = useRef<string | null>(null);
  const [bookingSlot, setBookingSlot] = useState<{
    profId: string;
    time: string;
    /** só quando o agendamento vem do alerta humano: toda outra abertura o descarta */
    telefone?: string;
    /** aberto pelo "Encaixar" da Lista do dia */
    encaixe?: boolean;
    /** só pelo "Marcar retorno" */
    retorno?: { loja: string; cliente: { id: string; name: string }; servicoId: string };
  }>({
    profId: "",
    time: "09:00",
  });

  // Horário visual da grade vem de business_hours via helper compartilhado
  // (src/lib/agenda/expediente/business-hours.ts). Aba "Dia" usa o weekday da data; aba "Semana"
  // usa a união (min/max) dos dias abertos da semana exibida.
  const horasDoDia = comEspeciais(businessHours, diasEspeciais, [
    somarDias(diaExibido, -1),
    diaExibido,
  ]);
  const dayHours = computeDayHours(horasDoDia, diaExibido);
  const weekHours = computeWeekHours(
    comEspeciais(
      businessHours,
      diasEspeciais,
      [0, 1, 2, 3, 4, 5, 6].map((i) => somarDias(week.weekStartISO, i)),
    ),
    week.weekStartLocal,
  );

  // intervalo (almoço) do dia exibido, do expediente da loja
  const expedienteDoDia = horasDoDia.find((h) => h.weekday === diaDaSemana(diaExibido));
  const intervaloDoDia =
    expedienteDoDia &&
    !expedienteDoDia.closed &&
    expedienteDoDia.break_start &&
    expedienteDoDia.break_end
      ? { inicio: expedienteDoDia.break_start, fim: expedienteDoDia.break_end }
      : null;

  useEffect(() => {
    if (!shop?.id) return;
    const loja = shop.id;
    let vivo = true;
    // uma leitura por loja (não por cartão); sem resposta, o selo de clube some
    void fetchEntitlements(shop.id)
      .then((e) => {
        if (vivo) setClubeDaLoja({ loja, ligado: Boolean(e?.features?.clube_assinatura) });
      })
      .catch(() => {
        if (vivo) setClubeDaLoja({ loja, ligado: false });
      });
    return () => {
      vivo = false;
    };
  }, [shop?.id]);

  // "+ Novo": abre a reserva no primeiro profissional, no próximo quarto de hora
  // (hoje) ou no início da grade (outro dia). Dia fechado, fora do expediente e
  // loja sem horário NÃO são recusados aqui: quem decide é o banco (20261124002370),
  // e o diálogo mostra o mesmo aviso de todos os pontos de entrada (encaixe com
  // confirmação da equipe, ou o caminho por papel na loja sem horário)
  function novoAgendamento(telefone?: string) {
    const prof = professionals[0]?.id ?? "";
    if (!prof) {
      toast.error(
        cadastroFalhou?.profissionais
          ? "Não foi possível carregar os profissionais. Use Tentar de novo no aviso acima."
          : "Cadastre um profissional para agendar.",
      );
      return;
    }
    let minutos = dayHours.startHour * 60;
    let aPartirDeMin = 0;
    if (diaExibido === hojeNaLoja(new Date(), fuso)) {
      const agora = new Date();
      const agoraMin =
        (agora.getTime() - instanteNaLoja(diaExibido, "00:00", fuso).getTime()) / 60_000;
      aPartirDeMin = Math.ceil(agoraMin / 15) * 15;
      minutos = Math.max(minutos, aPartirDeMin);
    }
    // o primeiro horário LIVRE do expediente (PH-15): na abertura exata, pulando o intervalo e os
    // atendimentos do profissional. Sem expediente no dia (ou sem horário livre), segue o ponto de
    // partida de antes e o banco decide, com o aviso de sempre.
    if (diaTemExpediente(expedienteDoDia)) {
      const meiaNoite = instanteNaLoja(diaExibido, "00:00", fuso).getTime();
      const livre = primeiroHorarioLivre({
        abre: expedienteDoDia.opens_at,
        fecha: expedienteDoDia.closes_at,
        intervalo: intervaloDoDia,
        aPartirDeMin,
        ocupados: rows
          .filter((r) => r.professional_id === prof && ocupaHorario(r.status))
          .map((r) => ({
            inicioMin: (new Date(r.starts_at).getTime() - meiaNoite) / 60_000,
            fimMin: (new Date(r.ends_at).getTime() - meiaNoite) / 60_000,
          })),
      });
      if (livre !== null) minutos = livre;
    }
    // a única recusa daqui é de calendário: o dia de hoje acabou
    if (minutos >= 24 * 60) {
      if (telefone) {
        // veio do "Agendar" de um alerta: a pessoa não perde o telefone nem o caminho; o agendamento
        // abre no dia seguinte (o efeito do atalho chama de novo, já com o dia trocado)
        toast.info("Hoje já acabou. Abrindo o agendamento para amanhã.");
        const amanha = somarDias(diaExibido, 1);
        setDate(amanha);
        setTelefonePendente({ telefone, loja: shop?.id, aguardaDia: amanha });
        return;
      }
      toast.info("Não há mais horário hoje. Escolha outro dia para agendar.");
      return;
    }
    const hh = String(Math.floor(minutos / 60)).padStart(2, "0");
    const mm = String(minutos % 60).padStart(2, "0");
    setBookingSlot({ profId: prof, time: `${hh}:${mm}`, telefone });
    setBookingOpen(true);
  }

  /** Volta do cliente (3484): o agendamento abre no dia sugerido, com o mesmo cliente, serviço, profissional e hora. */
  function marcarRetorno(a: Row, dia: string) {
    if (!shop?.id || !a.client?.id || !a.service?.id) return;
    setSelectedAppointmentId(null);
    setDate(dia);
    setView((v) => (v === "day" || v === "lista" ? v : celular ? "lista" : "day"));
    setBookingSlot({
      // quem saiu da equipe não entra: a pessoa escolhe outro
      profId: professionals.find((p) => p.id === a.professional_id)?.id ?? "",
      time: formatTimeBR(a.starts_at, fuso),
      retorno: {
        loja: shop.id,
        cliente: { id: a.client.id, name: a.client.name },
        servicoId: a.service.id,
      },
    });
    setBookingOpen(true);
  }

  // o atalho do endereço vale uma vez e sai da barra na hora (recarregar não repete, e o
  // telefone não fica no endereço). O agendamento espera os profissionais da loja.
  // guarda a loja em que o atalho chegou (se já havia uma): não abre em outra
  const [telefonePendente, setTelefonePendente] = useState<{
    telefone: string;
    loja: string | undefined;
    /** o atalho foi levado para este dia (o de hoje acabou): só abre depois da leitura dele */
    aguardaDia?: string;
  } | null>(null);
  const [linkPendente, setLinkPendente] = useState<{
    dia: string;
    atendimento: string | undefined;
    loja: string | undefined;
  } | null>(null);
  // o atendimento do link, no dia e na loja em que foi aberto
  const [destaque, setDestaque] = useState<{ id: string; dia: string; loja: string } | null>(null);
  const destacadoId =
    destaque && destaque.loja === shop?.id && destaque.dia === diaExibido ? destaque.id : null;
  useEffect(() => {
    if (!atalho.phone && !atalho.aba && !atalho.dia) return;
    if (atalho.aba === "bloqueios") setView("blocks");
    if (atalho.phone) {
      setTelefonePendente({ telefone: atalho.phone, loja: lojaVivaRef.current ?? undefined });
    }
    if (atalho.dia) {
      setLinkPendente({
        dia: atalho.dia,
        atendimento: atalho.atendimento,
        loja: lojaVivaRef.current ?? undefined,
      });
    }
    void navegar({ to: "/admin/agenda", search: {}, replace: true });
  }, [atalho.phone, atalho.aba, atalho.dia, atalho.atendimento, navegar]);

  // espera a loja: antes dela o fuso é o da plataforma, e o dia do link seria trocado pelo "hoje" da loja
  useEffect(() => {
    if (!linkPendente || !shop?.id) return;
    setLinkPendente(null);
    if (linkPendente.loja && linkPendente.loja !== shop.id) return;
    setDate(linkPendente.dia);
    setView((v) => (v === "day" || v === "lista" ? v : celular ? "lista" : "day"));
    setProfissionalDoCelular(null);
    setDestaque(
      linkPendente.atendimento
        ? { id: linkPendente.atendimento, dia: linkPendente.dia, loja: shop.id }
        : null,
    );
  }, [linkPendente, shop?.id, celular]);

  const abrirNovoRef = useRef(novoAgendamento);
  abrirNovoRef.current = novoAgendamento;
  const cadastroPronto = Boolean(shop?.id) && blocosValem && cadastroLidoDe === shop?.id;
  const diaDasLinhas = linhasLidas.loja === (shop?.id ?? null) ? linhasLidas.dia : undefined;
  useEffect(() => {
    if (!telefonePendente || !cadastroPronto) return;
    if (telefonePendente.aguardaDia) {
      // levado para amanhã: se a pessoa foi para outro dia, o atalho vale só para o dia dele; senão
      // espera a leitura de amanhã (o primeiro horário livre depende dos atendimentos do dia certo)
      if (diaExibido !== telefonePendente.aguardaDia) {
        setTelefonePendente(null);
        return;
      }
      if (diaDasLinhas !== telefonePendente.aguardaDia) return;
    }
    // sem como abrir (loja sem profissional, dia acabado), o telefone é descartado
    setTelefonePendente(null);
    if (telefonePendente.loja && telefonePendente.loja !== shop?.id) return;
    abrirNovoRef.current(telefonePendente.telefone);
  }, [telefonePendente, cadastroPronto, shop?.id, diaExibido, diaDasLinhas]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      appointmentsLoadVersionRef.current += 1;
      blocksLoadVersionRef.current += 1;
      clubeLoadVersionRef.current += 1;
    };
  }, []);

  // silencioso: releitura depois de uma ação ou do tempo real, sem trocar a tela pelo
  // indicador de carregamento (que desmontava o botão em foco e jogava o foco no topo)
  const load = useCallback(
    async (opcoes?: { silencioso?: boolean }) => {
      if (!shop || !mountedRef.current) return;
      const requestVersion = ++appointmentsLoadVersionRef.current;
      if (!opcoes?.silencioso) setLoading(true);
      let start: Date, end: Date;
      if (view === "week") {
        // semana inteira na loja (domingo 00:00 até o domingo seguinte), sem o fuso do navegador
        start = instanteNaLoja(week.weekStartISO, "00:00", fuso);
        end = new Date(
          instanteNaLoja(somarDias(week.weekStartISO, 7), "00:00", fuso).getTime() - 1,
        );
      } else if (view === "mes") {
        // mês inteiro do campo Data, na loja (antes a aba Mês lia só o dia: o mapa
        // mostrava os agendamentos de um dia — PLANO-BRIZU 2.3a)
        start = instanteNaLoja(inicioDoMes(diaExibido), "00:00", fuso);
        end = new Date(
          instanteNaLoja(inicioDoMesSeguinte(diaExibido), "00:00", fuso).getTime() - 1,
        );
      } else {
        // dia inteiro na loja, independente do fuso do navegador
        start = instanteNaLoja(diaExibido, "00:00", fuso);
        end = new Date(instanteNaLoja(somarDias(diaExibido, 1), "00:00", fuso).getTime() - 1);
      }
      const BASE =
        "id, starts_at, ends_at, status, price, preco_a_confirmar, professional_id, checked_in_at, client_confirmed_at, survey_sent_at, reminder_24h_sent_at, reminder_2h_sent_at, cancelled_at, cancellation_reason, rescheduled_at, rescheduled_by, recurrence_rule, client_id, atendido_nome, atendido_declaracao_em, professional:professionals(name), service:services(id, name)";
      const OBSERVACAO = "observacao:brizu_observacoes_da_ficha(texto)";
      const consultar = (cliente: string) =>
        supabase
          .from("appointments")
          .select(`${BASE}, client:clients(${cliente})`)
          .eq("shop_id", shop.id)
          .gte("starts_at", start.toISOString())
          .lte("starts_at", end.toISOString())
          .order("starts_at", { ascending: true });
      // os selos (aniversário, frequente, clube) vêm na MESMA consulta; se a parte
      // nova falhar, a agenda não pode abrir vazia: repete só com os campos de sempre
      // última visita concluída do cliente (critério "frequente" de client_intelligence:
      // 5+ visitas e a última há até 45 dias), embutida na mesma consulta
      // os selos só aparecem na visão Dia: a Semana (7 dias) e o Mês não pagam o embutido
      let data: unknown[] | null = null;
      let error: unknown = null;
      try {
        if (view === "mes" || view === "week") {
          // Mês e Semana em páginas por cursor (lerTodasAsPaginas): o PostgREST
          // corta cada resposta em 1000 linhas e a semana de uma loja movimentada
          // vinha truncada em silêncio (PLANO-BRIZU 2.3g). Ordem TOTAL (horário,
          // depois id); passou de 60.000 linhas: erro visível, não grade incompleta.
          const lida = await lerTodasAsPaginas<{ id: string; starts_at: string }>(
            (depoisDe, tamanho) => {
              // consultar() já ordena por starts_at; com o id, a ordem é (starts_at, id),
              // a mesma do cursor
              // o Mês é um mapa de contagem: não paga a observação
              let q = consultar(view === "week" ? `id, name, ${OBSERVACAO}` : "name").order("id", {
                ascending: true,
              });
              if (depoisDe) {
                // cursor (horário, id): a página começa depois da última linha lida
                q = q
                  .gte("starts_at", depoisDe.starts_at)
                  .or(
                    `starts_at.gt."${depoisDe.starts_at}",and(starts_at.eq."${depoisDe.starts_at}",id.gt.${depoisDe.id})`,
                  );
              }
              return q.limit(tamanho) as unknown as PromiseLike<
                RespostaDaPagina<{ id: string; starts_at: string }>
              >;
            },
            {
              seguir: () =>
                mountedRef.current && requestVersion === appointmentsLoadVersionRef.current,
            },
          );
          if (lida.tipo === "cancelada") return;
          if (lida.tipo === "erro") error = lida.erro;
          else data = lida.linhas;
        } else {
          const r = await consultar(
            `id, name, ${OBSERVACAO}, total_completed, ultima_visita:appointments(starts_at, status, shop_id)`,
          )
            .eq("client.ultima_visita.status", "completed")
            .eq("client.ultima_visita.shop_id", shop.id)
            .order("starts_at", { referencedTable: "client.ultima_visita", ascending: false })
            .limit(1, { referencedTable: "client.ultima_visita" });
          ({ data, error } = r);
          if (error) {
            logger.warn("[agenda] consulta com selos falhou; repetindo sem selos", error);
            ({ data, error } = await consultar(`id, name, ${OBSERVACAO}`));
          }
          // 3661: telefone e aniversário não vêm mais embutidos (colunas revogadas); busca pela função
          // de contato (da própria loja, com teto e registro), só na vista Dia, e junta às linhas.
          if (!error && data) {
            data = (await anexarContatos(
              supabase,
              shop.id,
              data as unknown as LinhaComContato[],
            )) as typeof data;
          }
        }
      } catch (e) {
        // falha de rede (promessa rejeitada) também vira o aviso, nunca grade vazia
        error = e;
      }
      if (!mountedRef.current || requestVersion !== appointmentsLoadVersionRef.current) return;
      if (error) {
        // leitura que falha não é "dia sem agendamento": a tela mostra o aviso com
        // Tentar de novo no lugar da grade (PLANO-BRIZU 2.3a)
        logger.warn("[agenda] agendamentos não carregaram", error);
        setErroAgenda(shop.id);
        setLinhasLidas({ loja: shop.id, rows: SEM_LINHAS, dia: diaExibido });
      } else {
        setErroAgenda(null);
        setLinhasLidas({
          loja: shop.id,
          // quem chegou sem hora e sem ficha aparece pelo nome anotado; sem id, não há ficha para abrir
          rows: ((data ?? []) as unknown as Array<Row & { atendido_nome?: string | null }>).map(
            (r) => (r.client || !r.atendido_nome ? r : { ...r, client: { name: r.atendido_nome } }),
          ) as Row[],
          dia: diaExibido,
        });
      }
      setLoading(false);
    },
    [shop, diaExibido, view, week.weekStartISO, fuso],
  );
  const loadRef = useRef(load);
  loadRef.current = load;
  // "Chegou" da equipe: o mesmo caminho do Hoje; a grade é relida depois
  const registrarChegada = useRegistrarChegada(shop?.id, () => loadRef.current());

  const erroDaGrade = agendaFalhou ? (
    <AvisoDeErro
      mensagem="Não foi possível carregar os agendamentos. Nada foi apagado: tente de novo."
      onTentar={() => void load()}
    />
  ) : null;
  // mês da aba Mês = mês do campo Data, como data pura: a grade e a consulta
  // usam o mesmo calendário da loja, nunca o fuso do navegador (2.3g)
  const mesExibido = useMemo(() => inicioDoMes(diaExibido), [diaExibido]);

  // Selo de clube, separado da grade: a grade não espera nem recarrega por ele
  // (o plano da loja chega depois e só dispara esta leitura). A função só
  // devolve QUAIS clientes têm clube ativo nesta loja; a RLS de subscriptions
  // segue fechada.
  useEffect(() => {
    if (!shop?.id) return;
    const loja = shop.id;
    const versao = ++clubeLoadVersionRef.current;
    const ids = [...new Set(rows.map((r) => r.client?.id).filter((x): x is string => !!x))];
    if (view === "week" || !clubeLigado || ids.length === 0) {
      setClubeLido({ loja, ids: new Set() });
      return;
    }
    void (async () => {
      // lotes de 500 (limite da função); qualquer lote com erro, rejeitado ou
      // sem dado = nenhum selo de clube (falha fechada: nunca um selo parcial)
      const lotes: string[][] = [];
      for (let i = 0; i < ids.length; i += 500) lotes.push(ids.slice(i, i + 500));
      const respostas = await Promise.allSettled(
        lotes.map((l) => Promise.resolve(lerClientesComClube(loja, l))),
      );
      if (!mountedRef.current || versao !== clubeLoadVersionRef.current) return;
      const confirmadas: string[] = [];
      for (const r of respostas) {
        if (r.status !== "fulfilled" || r.value.error || !Array.isArray(r.value.data)) {
          logger.warn(
            "[agenda] clube não confirmado; sem selo de clube",
            r.status === "fulfilled" ? (r.value.error ?? "sem dado") : r.reason,
          );
          setClubeLido({ loja, ids: new Set() });
          return;
        }
        confirmadas.push(...r.value.data);
      }
      setClubeLido({ loja, ids: new Set(confirmadas) });
    })();
  }, [shop?.id, rows, view, clubeLigado]);

  const loadBlocks = useCallback(async () => {
    if (!shop || !mountedRef.current) return;
    const requestVersion = ++blocksLoadVersionRef.current;
    // troca de loja: nada da loja anterior pode aparecer na nova, nem em falha parcial
    if (lojaCarregadaRef.current !== shop.id) {
      lojaCarregadaRef.current = shop.id;
      setBlocks([]);
      setProfessionals([]);
      setBusinessHours([]);
      setDiasEspeciais([]);
      setLojaDosBlocos(shop.id);
      // e nenhum agendamento, detalhe ou reserva da loja anterior fica na tela
      setLinhasLidas({ loja: null, rows: SEM_LINHAS });
      setSelectedAppointmentId(null);
      setBookingOpen(false);
    }
    try {
      // cada leitura vale por si: os bloqueios (server fn) falharem não pode
      // derrubar profissionais e expediente (a grade cairia no horário padrão)
      const [bsR, profsR, hoursR, especiaisR] = await Promise.allSettled([
        blocksFn({ data: { shopId: shop.id } }),
        supabase.from("professionals").select("id, name").eq("shop_id", shop.id),
        supabase
          .from("business_hours")
          .select("weekday, opens_at, closes_at, closed, break_start, break_end")
          .eq("shop_id", shop.id),
        // só a grade usa: sem esta leitura ela mostra o horário da semana, e avisa
        (async () =>
          supabase.rpc("brizu_dias_especiais", {
            _shop_id: shop.id,
            _de: somarDias(hojeNaLoja(new Date(), fuso), -90),
            _ate: somarDias(hojeNaLoja(new Date(), fuso), 400),
          }))(),
      ]);
      if (!mountedRef.current || requestVersion !== blocksLoadVersionRef.current) return;
      const blocosOk = bsR.status === "fulfilled";
      if (blocosOk) setBlocks(bsR.value);
      else logger.warn("loadBlocks: bloqueios falharam", bsR.reason);
      const profsOk = profsR.status === "fulfilled" && !profsR.value.error;
      const horasOk = hoursR.status === "fulfilled" && !hoursR.value.error;
      const especiaisOk = especiaisR.status === "fulfilled" && !especiaisR.value.error;
      // a leitura terminou (com ou sem falha): o atalho do endereço pode seguir
      setCadastroLidoDe(shop.id);
      setErroCadastro(
        profsOk && horasOk && blocosOk && especiaisOk
          ? null
          : {
              loja: shop.id,
              profissionais: !profsOk,
              expediente: !horasOk,
              bloqueios: !blocosOk,
              especiais: !especiaisOk,
            },
      );
      if (profsOk) {
        setProfessionals((profsR.value.data ?? []) as Array<{ id: string; name: string }>);
      } else {
        logger.warn("loadBlocks: profissionais falharam", profsR);
      }
      if (especiaisOk) {
        setDiasEspeciais(
          especiaisDoBanco(
            (especiaisR.value.data ?? []) as unknown as Parameters<typeof especiaisDoBanco>[0],
          ),
        );
      } else {
        logger.warn("loadBlocks: dias especiais falharam", especiaisR);
      }
      if (!horasOk) {
        logger.warn("loadBlocks: expediente falhou", hoursR);
        return;
      }
      setBusinessHours(
        (hoursR.value.data ?? []) as Array<{
          weekday: number;
          opens_at: string | null;
          closes_at: string | null;
          closed: boolean;
          break_start: string | null;
          break_end: string | null;
        }>,
      );
    } catch (e) {
      logger.warn("loadBlocks failed", e);
    }
  }, [shop, blocksFn, fuso]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadBlocks();
  }, [loadBlocks]);

  // Realtime: qualquer mudança em appointments/blocks do shop recarrega a agenda
  useAppointmentsRealtime({ shopId: shop?.id ?? null }, () => {
    void load({ silencioso: true });
    void loadBlocks();
  });

  const surveyFn = useServerFn(sendPostServiceSurvey);
  const policyFn = useServerFn(applyCancellationPolicy);
  const statusFn = useServerFn(setAppointmentStatusServer);
  const selectedAppointment = rows.find((row) => row.id === selectedAppointmentId) ?? null;
  const observacaoDoCliente = useObservacoesDoCliente(
    selectedAppointment ? [selectedAppointment.id] : [],
  );
  const [faltaPara, setFaltaPara] = useState<AlvoDaFalta | null>(null);
  // a confirmação é da loja em que foi aberta: trocou de loja, ela some E é descartada
  // (voltar para a loja antiga não pode reabrir a confirmação velha sozinha)
  const faltaVisivel = faltaPara && faltaPara.shopId === shop?.id ? faltaPara : null;
  if (faltaPara && !faltaVisivel) setFaltaPara(null);
  // cancelar também pede confirmação (a mesma caixa da falta); mesma regra de loja
  const [cancelarPara, setCancelarPara] = useState<AlvoDaFalta | null>(null);
  const cancelarVisivel = cancelarPara && cancelarPara.shopId === shop?.id ? cancelarPara : null;
  if (cancelarPara && !cancelarVisivel) setCancelarPara(null);
  // serviço "a partir de" ou "a combinar": o banco só conclui depois do valor final (mesma regra de loja)
  const [valorPara, setValorPara] = useState<AlvoDoValorFinal | null>(null);
  const valorVisivel = valorPara && valorPara.shopId === shop?.id ? valorPara : null;
  if (valorPara && !valorVisivel) setValorPara(null);
  // concluir antes do dia do atendimento: o servidor pede o aviso (CONFIRM_EARLY)
  const [adiantarPara, setAdiantarPara] = useState<AlvoDoAdiantar | null>(null);
  const adiantarVisivel = adiantarPara && adiantarPara.shopId === shop?.id ? adiantarPara : null;
  if (adiantarPara && !adiantarVisivel) setAdiantarPara(null);

  /*
   * A falta é DINHEIRO: o evento de cobrança é gravado pelo banco na MESMA transação do
   * status (migração 20261124001920), então não há mais "falta sem registro" nova. As
   * antigas seguem no aviso de faltas sem registro, com "Registrar de novo".
   */
  async function confirmarFalta(alvo: AlvoDaFalta) {
    setFaltaPara(null);
    const r = await marcarFalta({ gravarStatus: statusFn }, alvo.shopId, alvo.appointmentId);
    if (!mountedRef.current) return;
    if (r.tipo === "status_falhou") {
      toast.error("Não foi possível marcar a falta. Confira a conexão e tente de novo.");
    } else if (r.tipo === "status_recusado") {
      toast.error(
        r.code === "INVALID_STATE"
          ? "Este atendimento não pode mais ser alterado: ele já foi encerrado."
          : r.code === "NOT_FOUND"
            ? "Atendimento não encontrado ou sem acesso."
            : r.code === "READ_ONLY"
              ? MENSAGEM_LOJA_SOMENTE_LEITURA
              : r.code === "ABSENT"
                ? MENSAGEM_PROFISSIONAL_AUSENTE
                : r.code === "ARRIVED"
                  ? MENSAGEM_CLIENTE_JA_CHEGOU
                  : r.code === "SESSION_EXPIRED"
                    ? MENSAGEM_SESSAO_EXPIRADA
                    : "Não foi possível marcar a falta.",
      );
    } else if (r.tipo === "sem_confirmacao") {
      toast.warning(MENSAGEM_FALTA_SEM_CONFIRMACAO);
    } else {
      toast.success(mensagemDaFaltaRegistrada(r.valorGravado));
    }
    // também na recusa: outra pessoa pode ter mudado a situação, e o botão some do mesmo jeito
    focoAposAcaoRef.current = alvo.appointmentId;
    void load({ silencioso: true });
  }

  async function updateStatus(id: string, status: AppointmentStatus) {
    if (!shop) return;
    // a ação inteira vai para a loja onde foi pedida, mesmo depois dos awaits
    const lojaDaAcao = shop.id;
    const apt = rows.find((r) => r.id === id);
    // falta não é um clique só (lista, quadro, detalhe e linha do tempo passam aqui):
    // pede confirmação com a prévia da cobrança e segue pelo marcarFalta (F18)
    if (status === "no_show") {
      setFaltaPara({
        shopId: lojaDaAcao,
        appointmentId: id,
        descricao: apt
          ? `${apt.client?.name ?? doRamo("Cliente")} às ${formatTimeBR(apt.starts_at, fuso)}${
              apt.service?.name ? ` (${apt.service.name})` : ""
            }`
          : "Atendimento selecionado",
      });
      return;
    }
    if (status === "canceled") {
      // um toque só no celular cancelaria o horário de alguém: pede confirmação, com o nome e a hora
      setCancelarPara({
        shopId: lojaDaAcao,
        appointmentId: id,
        descricao: apt
          ? `${apt.client?.name ?? doRamo("Cliente")} às ${formatTimeBR(apt.starts_at, fuso)}${
              apt.service?.name ? ` (${apt.service.name})` : ""
            }`
          : "Atendimento selecionado",
      });
      return;
    }
    return gravarStatus(id, status);
  }

  async function confirmarCancelamento(alvo: AlvoDaFalta, devolucao: Devolucao | null) {
    setCancelarPara(null);
    // a confirmação é da loja em que foi aberta: se a loja mudou no meio, não grava
    if (alvo.shopId !== shop?.id) return;
    await cancelarComDevolucao(
      () => gravarStatus(alvo.appointmentId, "canceled", devolucao),
      devolucao,
    );
  }

  /** Serviço "a partir de" ou "a combinar": pede o valor final antes de concluir ou de abrir a comanda. */
  function pedirValorFinal(id: string) {
    if (!shop) return;
    const apt = rows.find((r) => r.id === id);
    setValorPara({
      shopId: shop.id,
      appointmentId: id,
      descricao: apt
        ? `${apt.client?.name ?? doRamo("Cliente")} às ${formatTimeBR(apt.starts_at, fuso)}${
            apt.service?.name ? ` (${apt.service.name})` : ""
          }`
        : "Atendimento selecionado",
      anunciado: Number(apt?.price ?? 0),
    });
  }

  /** Grava o status (concluir, confirmar, cancelar já confirmado) e relê a grade. */
  async function gravarStatus(
    id: string,
    status: AppointmentStatus,
    devolucao: Devolucao | null = null,
    adiantar = false,
  ): Promise<RespostaDoCancelamento> {
    if (!shop) return { ok: false };
    const lojaDaAcao = shop.id;
    const apt = rows.find((r) => r.id === id);
    if (status === "canceled" && apt) {
      try {
        const p = await policyFn({ data: { appointmentId: id } });
        if (p.amount > 0)
          toast.info(`Política: ${formatMoney(p.amount)} (${p.percent}%) registrado.`);
      } catch (e) {
        logger.warn("policy preview failed", e);
      }
    }
    // confirmar é reversível e não mexe em dinheiro: o cartão muda na hora
    const antes = status === "confirmed" ? apt?.status : undefined;
    // só troca se o cartão ainda estiver como foi deixado: uma releitura pode ter trazido outra coisa
    const pintar = (de: AppointmentStatus, para: AppointmentStatus) =>
      setLinhasLidas((lidas) =>
        lidas.loja === lojaDaAcao
          ? {
              ...lidas,
              rows: lidas.rows.map((r) =>
                r.id === id && r.status === de ? { ...r, status: para } : r,
              ),
            }
          : lidas,
      );
    if (antes) pintar(antes, status);
    let result: Awaited<ReturnType<typeof statusFn>>;
    try {
      result = await statusFn({
        data: {
          shopId: lojaDaAcao,
          appointmentId: id,
          status,
          ...(devolucao ? { devolver: devolucao } : {}),
          ...(adiantar ? { adiantar } : {}),
        },
      });
    } catch (e) {
      // com devolução, quem chama avisa que o resultado é incerto (cancelarComDevolucao)
      if (devolucao) throw e;
      logger.warn("[agenda] mudança de situação falhou", resumoDoErro(e));
      if (!mountedRef.current) return SEM_RESPOSTA;
      if (antes) pintar(status, antes);
      toast.error("Não foi possível atualizar o atendimento. Confira a conexão.");
      // a resposta pode ter se perdido depois de gravada: a releitura diz o que valeu
      focoAposAcaoRef.current = id;
      // a leitura da loja em vigor agora, que pode não ser a de quando o pedido saiu
      void loadRef.current({ silencioso: true });
      return SEM_RESPOSTA;
    }
    if (!mountedRef.current) return result;
    if (antes && !result.ok) pintar(status, antes);
    if (!result.ok && result.code === "CONFIRM_EARLY" && apt) {
      setAdiantarPara({ shopId: lojaDaAcao, appointmentId: id, inicio: apt.starts_at });
      return result;
    }
    if (!result.ok && result.code === "PRICE_TO_CONFIRM") {
      pedirValorFinal(id);
      return result;
    }
    if (!result.ok) {
      const message =
        result.code === "INSUFFICIENT_STOCK"
          ? "Estoque insuficiente. Reponha o insumo antes de concluir o atendimento."
          : result.code === "LEGACY_COMPLETED"
            ? "Atendimento antigo já concluído. Nenhuma baixa retroativa foi feita."
            : result.code === "INVALID_STATE"
              ? "Este atendimento não pode mais ser alterado: ele já foi encerrado."
              : result.code === "NOT_FOUND"
                ? "Atendimento não encontrado ou sem acesso."
                : result.code === "READ_ONLY"
                  ? MENSAGEM_LOJA_SOMENTE_LEITURA
                  : result.code === "SIGNAL_OWNER"
                    ? MENSAGEM_SO_A_DONA_CANCELA
                    : result.code === "ABSENT"
                      ? MENSAGEM_PROFISSIONAL_AUSENTE
                      : result.code === "ARRIVED"
                        ? MENSAGEM_CLIENTE_JA_CHEGOU
                        : result.code === "SESSION_EXPIRED"
                          ? MENSAGEM_SESSAO_EXPIRADA
                          : result.code === "PAYMENT_CHANGED"
                            ? TEXTOS_DO_PAGO.valorMudou
                            : result.code === "REFUND_ALREADY_REQUESTED"
                              ? TEXTOS_DO_PAGO.devolucaoJaPedida
                              : result.code === "REFUND_TRANSFER_PENDING"
                                ? TEXTOS_DO_PAGO.repasseARefazer
                                : "Não foi possível atualizar o atendimento.";
      toast.error(message);
      focoAposAcaoRef.current = id;
      void load({ silencioso: true });
      return result;
    }
    toast.success(
      status === "completed"
        ? result.idempotentHit
          ? "Atendimento já estava concluído."
          : `Atendimento concluído com ${result.consumptionsCreated} baixa(s) de insumo.`
        : status === "confirmed"
          ? `Agendamento de ${apt?.client?.name ?? doRamo("Cliente")} confirmado`
          : "Atualizado",
    );
    avisarComandaAberta(result);
    try {
      // aviso ao cliente, Google Agenda e oferta da vaga NÃO saem mais daqui: o
      // gatilho de status enfileira tudo na mesma transação (outbox_events,
      // migração 001510) e o consumidor entrega com nova tentativa — falha na
      // tela ou repetição do comando não perde nem duplica efeito
      if (status === "completed" && !result.idempotentHit)
        await surveyFn({ data: { appointmentId: id } });
    } catch (e) {
      logger.warn("post-update dispatch failed:", e);
    }
    // marcado só agora: a próxima leitura que chegar já é posterior à gravação
    focoAposAcaoRef.current = id;
    void load({ silencioso: true });
    return result;
  }

  // trocou de dia, loja ou aba antes da releitura: o pedido de foco não vale mais
  // (declarado antes do efeito abaixo, que consome o pedido)
  useEffect(() => {
    focoAposAcaoRef.current = null;
  }, [diaExibido, week.weekStartISO, shop?.id, view]);

  // o foco só volta se caiu no <body> (o botão usado saiu da tela): quem já foi para
  // outro lugar não é puxado de volta. Com o detalhe aberto, quem devolve é o diálogo.
  // Vale uma vez: a primeira leitura consome o pedido
  useEffect(() => {
    const id = focoAposAcaoRef.current;
    if (!id) return;
    focoAposAcaoRef.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const painel = raizRef.current?.querySelector<HTMLElement>(
      '[role="tabpanel"][data-state="active"]',
    );
    (painel?.querySelector<HTMLElement>(`[data-atendimento="${id}"]`) ?? painel)?.focus();
  }, [rows]);

  // o atendimento do link entra na tela e recebe o foco uma vez, quando o cartão aparece (a grade
  // espera também os profissionais). Só procura no que esta loja já leu: atendimento de outra loja, sem
  // acesso ou que não existe dá no mesmo, o dia sem destaque
  const mostrouDestaque = useRef<typeof destaque>(null);
  useEffect(() => {
    if (!destaque || !destacadoId || mostrouDestaque.current === destaque) return;
    const cartao = raizRef.current?.querySelector<HTMLElement>(
      `[role="tabpanel"][data-state="active"] [data-atendimento="${destacadoId}"]`,
    );
    if (!cartao) return;
    mostrouDestaque.current = destaque;
    cartao.scrollIntoView({ block: "center" });
    if (!document.activeElement || document.activeElement === document.body) {
      cartao.focus({ preventScroll: true });
    }
  }, [destaque, destacadoId, rows, professionals, view, loading]);

  /*
   * Arrastar na grade do Dia, pela função do banco brizu_mover_atendimento (migração
   * 20261124001940): `authenticated` só lê appointments, então o UPDATE pelo navegador
   * dava "permission denied". A função confere a equipe da loja com a linha travada e
   * o choque de horário, a reserva de pagamento e o bloqueio no banco (com a trava do
   * profissional), e grava o histórico. Conflito só com a agenda do Google do
   * profissional (decisão E1, 20261124002320) ou horário fora do expediente da loja
   * (decisão E2, 20261124002370): pergunta à equipe e, confirmando, move mesmo assim.
   */
  async function moverNoBanco(p: PedidoDeMover) {
    if (!mountedRef.current || lojaVivaRef.current !== p.loja) {
      toast.error("O estabelecimento mudou no meio da operação. O agendamento não foi movido.");
      return;
    }
    let r: RespostaMover;
    try {
      const { data, error } = await supabase.rpc("brizu_mover_atendimento", {
        _appointment_id: p.apptId,
        _professional_id: p.targetProf,
        _starts_at: p.inicio,
        _confirmar_google: p.confirmados.google,
        _confirmar_expediente: p.confirmados.expediente,
        _confirmar_intervalo: p.confirmados.intervalo,
        ...argumentosDaEscolha(p.valor),
        ...argumentosDoVisto(p.visto),
      });
      if (error || !data) throw error ?? new Error("resposta vazia");
      r = data as RespostaMover;
    } catch (e) {
      logger.error("[agenda] mover falhou", resumoDoErro(e));
      toast.error(
        erroDeImpasse(e)
          ? MENSAGEM_TENTE_DE_NOVO
          : "Não foi possível mover o agendamento. Confira a conexão.",
      );
      // a resposta pode ter se perdido depois de gravado: recarrega a
      // grade para não induzir a repetir (como a Semana faz)
      if (mountedRef.current) load();
      return;
    }
    if (!mountedRef.current) return;
    if (!r.ok && r.code === "VALOR_DIFERENTE" && r.troca) {
      // nada mudou: a equipe escolhe. Só o arraste mais recente pergunta, como nos avisos abaixo
      if (p.tentativa === tentativaDeMoverRef.current) setEscolhaDoValor({ p, troca: r.troca });
      return;
    }
    const aviso = avisoDoMover(r);
    if (aviso && !p.confirmados[aviso.motivo]) {
      // nada mudou: a equipe decide no aviso. Só o arraste mais recente pergunta;
      // o de um arraste anterior que responda atrasado é ignorado (não gravou nada,
      // e recarregar aqui atrapalharia o aviso do mais recente)
      if (p.tentativa === tentativaDeMoverRef.current) setMoverAviso({ p, ...aviso });
      return;
    }
    if (r.ok) toast.success("Agendamento movido");
    else toast.error(mensagemDoMover(r.code, fuso, r.ate, r.minutos));
    load();
  }

  // a lista de colunas do Dia (a de sempre) e o profissional escolhido no celular
  const profissionaisDaGrade =
    professionals.length > 0
      ? professionals
      : Array.from(
          new Map(
            rows
              .filter((r) => r.professional_id)
              .map((r) => [
                r.professional_id!,
                { id: r.professional_id!, name: r.professional?.name ?? "—" },
              ]),
          ).values(),
        );
  // no celular a Lista e o Dia dependem dos profissionais (o filtro e a coluna): esperar a leitura
  // do cadastro junto com a dos atendimentos, para o filtro não entrar depois e empurrar a lista
  const carregandoNoCelular = loading || (celular && !cadastroPronto);
  const profissionalEscolhido =
    profissionalDoCelular && profissionaisDaGrade.some((p) => p.id === profissionalDoCelular)
      ? profissionalDoCelular
      : null;
  // no celular o Dia é uma coluna por vez: o escolhido ou, sem escolha, o primeiro
  const profissionaisDoDia =
    celular && profissionaisDaGrade.length > 1
      ? profissionaisDaGrade.filter(
          (p) => p.id === (profissionalEscolhido ?? profissionaisDaGrade[0].id),
        )
      : profissionaisDaGrade;
  // abre na Lista do dia no celular (uma vez), a menos que o atalho peça os Bloqueios ou a
  // pessoa já tenha tocado numa aba: no servidor e na hidratação o celular ainda é "falso",
  // e quem tocava em "Dia" logo ao abrir era levado de volta à Lista
  useEffect(() => {
    if (!celular || abriuNaLista.current) return;
    abriuNaLista.current = true;
    if (escolheuAba.current) return;
    setView((v) => (v === "day" ? "lista" : v));
  }, [celular]);
  // a tela cresceu (girou o aparelho, janela maior): a aba Lista some, volta para o Dia
  useEffect(() => {
    if (!celular) setView((v) => (v === "lista" ? "day" : v));
  }, [celular]);

  // a ficha aberta pelo detalhe, da loja em que foi aberta (trocar de loja fecha)
  const [fichaAberta, setFichaAberta] = useState<{ id: string; loja: string } | null>(null);
  if (fichaAberta && fichaAberta.loja !== shop?.id) setFichaAberta(null);
  const idDaFicha = selectedAppointment?.client?.id;

  // o conteúdo do detalhe é o mesmo na folha (celular) e na caixa (desktop)
  const detalheDoAtendimento = selectedAppointment && (
    <div className="space-y-4">
      <ApptCard
        fuso={fuso}
        a={selectedAppointment}
        mostrarPagamento
        onUpdate={async (id, status) => {
          const resposta = await updateStatus(id, status);
          // sem resposta do servidor, o detalhe fica aberto para conferir
          if (resposta === SEM_RESPOSTA) return;
          if (mountedRef.current) setSelectedAppointmentId(null);
        }}
        onFaltaDesfeita={
          gerencia
            ? () => {
                setSelectedAppointmentId(null);
                void loadRef.current();
              }
            : undefined
        }
        onSerieCriada={() => void loadRef.current()}
        podePedirAvaliacaoDeNovo={gerencia}
        onAvaliacaoPedida={() => void loadRef.current({ silencioso: true })}
        onFaltaValorFinal={pedirValorFinal}
        onRemarcado={() => {
          setSelectedAppointmentId(null);
          void loadRef.current();
        }}
        onIncerto={() => void loadRef.current()}
        onChegou={registrarChegada}
        onMarcarRetorno={
          selectedAppointment.client?.id && selectedAppointment.service?.id
            ? (dia) => marcarRetorno(selectedAppointment, dia)
            : undefined
        }
        lojaId={shop?.id}
      />
      <ObservacaoDoCliente
        texto={observacaoDoCliente.textos.get(selectedAppointment.id)}
        falhou={observacaoDoCliente.falhou}
      />
      {selectedAppointment.client?.observacao && (
        <div className="rounded-lg border border-border p-3 text-sm">
          <div className="font-medium">Observação da ficha</div>
          <p className="whitespace-pre-wrap break-words">
            {selectedAppointment.client.observacao.texto}
          </p>
        </div>
      )}
      {idDaFicha && shop && (
        <Button
          type="button"
          variant="outline"
          aria-label={`Abrir ficha de ${selectedAppointment.client?.name ?? doRamo("Cliente")}`}
          onClick={() => setFichaAberta({ id: idDaFicha, loja: shop.id })}
        >
          Abrir ficha
        </Button>
      )}
      <HistoricoDoAtendimento appointmentId={selectedAppointment.id} fuso={fuso} />
    </div>
  );

  return (
    <div ref={raizRef} className="space-y-6">
      <HorarioDoAviso
        aviso={atalho.aviso}
        shopId={shop?.id ?? null}
        fuso={fuso}
        aoAchar={(h) =>
          setLinkPendente({ dia: diaNaLoja(h.starts_at, fuso), atendimento: h.id, loja: shop?.id })
        }
        aoFechar={() => void navegar({ to: "/admin/agenda", search: {}, replace: true })}
      />
      {escolhaDoValor && (
        <EscolhaDoValor
          troca={escolhaDoValor.troca}
          motivo="O novo profissional atende este serviço com outro valor ou outra duração."
          onCancelar={() => {
            setEscolhaDoValor(null);
            load();
          }}
          onConfirmar={(valor) => {
            const { p } = escolhaDoValor;
            setEscolhaDoValor(null);
            if (p.tentativa !== tentativaDeMoverRef.current) {
              toast.error("A agenda mudou no meio da operação. O agendamento não foi movido.");
              load();
              return;
            }
            void moverNoBanco({ ...p, valor });
          }}
        />
      )}
      <ConfirmarConflitoGoogle
        aberto={moverAviso !== null}
        acao="mover"
        motivo={moverAviso?.motivo}
        lojaId={moverAviso?.p.loja}
        detalhe={moverAviso?.detalhe}
        onCancelar={() => {
          setMoverAviso(null);
          // a grade volta ao que está gravado (o cartão arrastado não ficou lá)
          load();
        }}
        onConfirmar={() => {
          const aviso = moverAviso;
          setMoverAviso(null);
          if (!aviso) return;
          const { p, motivo } = aviso;
          if (p.tentativa !== tentativaDeMoverRef.current) {
            toast.error("A agenda mudou no meio da operação. O agendamento não foi movido.");
            load();
            return;
          }
          // o MESMO movimento, com mais este aviso confirmado
          void moverNoBanco({ ...p, confirmados: { ...p.confirmados, [motivo]: true } });
        }}
      />
      {valorVisivel && (
        <FixarValorFinal
          key={valorVisivel.appointmentId}
          alvo={valorVisivel}
          onFechar={() => setValorPara(null)}
          onFixado={(alvo, concluir) => {
            setValorPara(null);
            if (concluir) void gravarStatus(alvo.appointmentId, "completed");
            else {
              toast.success("Valor final gravado.");
              void load({ silencioso: true });
            }
          }}
        />
      )}
      <AdiantarConclusao
        alvo={adiantarVisivel}
        fuso={fuso}
        onFechar={() => setAdiantarPara(null)}
        onConfirmar={(alvo) => void gravarStatus(alvo.appointmentId, "completed", null, true)}
      />
      <ConfirmarFalta
        acao="cancelamento"
        alvo={cancelarVisivel}
        onCancelar={() => setCancelarPara(null)}
        onConfirmar={(alvo, devolucao) => void confirmarCancelamento(alvo, devolucao)}
      />
      <ConfirmarFalta
        alvo={faltaVisivel}
        onCancelar={() => setFaltaPara(null)}
        onConfirmar={(alvo) => void confirmarFalta(alvo)}
      />
      <div className="flex flex-wrap items-end gap-4 justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h1 className="text-2xl md:text-3xl font-bold">Agenda</h1>
            {/* varredura da LOJA (não depende do dia/visão nem de a grade ter carregado); relê a cada nova
                carga da grade. Pendência de trabalho, não erro: um chip de atenção no nível do título, depois
                dele no DOM (o leitor de tela ouve "Agenda" antes) e sem empurrar a grade (era uma faixa de
                ~58 px mais o respiro, acima das abas) */}
            <FaltasSemRegistro
              variante="chip"
              fuso={fuso}
              shopId={shop?.id ?? null}
              atualizacao={rows}
            />
          </div>
          {/* no celular as abas logo abaixo já dizem isso (e não há arraste): sem a frase, a grade sobe */}
          {celular ? null : (
            <p className="text-sm text-muted-foreground">
              Por dia, por semana (arraste para remarcar), por mês ou por situação.
            </p>
          )}
        </div>
        {(view === "day" || view === "lista") && celular ? (
          // no celular a data e o "Hoje" ficam na barra fixa abaixo das abas
          <Button className="h-11 min-w-11" onClick={() => novoAgendamento()}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Novo
          </Button>
        ) : view === "day" || view === "lista" ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="grid gap-1.5">
              <label className="text-xs text-muted-foreground" htmlFor="agenda-data">
                Data
              </label>
              <Input
                id="agenda-data"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-44"
              />
            </div>
            <Button
              variant="outline"
              className="h-11 min-w-11"
              onClick={() => setDate(hojeNaLoja(new Date(), fuso))}
              disabled={diaExibido === hoje}
            >
              <CalendarCheck className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Hoje
            </Button>
            <Button className="h-11 min-w-11" onClick={() => novoAgendamento()}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Novo
            </Button>
          </div>
        ) : view === "week" ? (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" onClick={week.prev} aria-label="Semana anterior">
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button variant="outline" size="sm" onClick={week.today}>
              {week.label}
            </Button>
            <Button variant="outline" size="icon" onClick={week.next} aria-label="Próxima semana">
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        ) : (
          <div className="grid gap-1.5">
            <label className="text-xs text-muted-foreground" htmlFor="agenda-data-outras">
              Data
            </label>
            <Input
              id="agenda-data-outras"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-48"
            />
          </div>
        )}
      </div>

      {cadastroFalhou && (
        <AvisoDeErro
          mensagem={`Não foi possível carregar ${[
            cadastroFalhou.profissionais && "os profissionais",
            cadastroFalhou.expediente &&
              "o horário do estabelecimento (a grade usa o horário padrão)",
            cadastroFalhou.bloqueios && "os bloqueios da agenda (horários bloqueados não aparecem)",
            cadastroFalhou.especiais &&
              "as datas com horário diferente (a grade usa o horário da semana)",
          ]
            .filter(Boolean)
            .join(", ")}.`}
          onTentar={() => void loadBlocks()}
        />
      )}

      <Tabs
        value={view}
        onValueChange={(v) => {
          // a Semana abre na semana do dia escolhido no Dia (o Mês já segue esse dia)
          if (v === "week" && diaDaSemanaSincronizada !== diaExibido) {
            setDiaDaSemanaSincronizada(diaExibido);
            week.irPara(diaExibido);
          }
          // qualquer troca de aba (qualquer origem) também conta como escolha da pessoa
          escolheuAba.current = true;
          setView(v as typeof view);
        }}
      >
        {/* Abas em caixa normal com sublinhado no item ativo, sem pílula (proposta Hallmark, item 11);
            o sublinhado usa a cor do texto, nunca coral (item 8). */}
        <div className="flex items-end border-b border-border">
          <TabsList
            onMouseDownCapture={() => {
              escolheuAba.current = true;
            }}
            onKeyDownCapture={() => {
              escolheuAba.current = true;
            }}
            // o Radix seleciona a aba ao receber o foco: quem chega pelo teclado também escolheu
            onFocusCapture={() => {
              escolheuAba.current = true;
            }}
            className="h-auto min-w-0 flex-1 justify-start gap-4 overflow-x-auto rounded-none bg-transparent p-0"
          >
            {(
              [
                ...(celular ? ([["lista", "Lista"]] as const) : []),
                ["day", "Dia"],
                ["week", "Semana"],
                ["mes", "Mês"],
                ["kanban", "Por situação"],
                // no celular os Bloqueios ficam no "⋯" (a aba aparece enquanto estão abertos; o "⋯"
                // continua montado: o Radix devolve o foco a ele ao fechar o menu)
                ...(!celular || view === "blocks" ? ([["blocks", "Bloqueios"]] as const) : []),
              ] as const
            ).map(([valor, rotulo]) => (
              <TabsTrigger
                key={valor}
                value={valor}
                className="-mb-px rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2 pt-1 text-muted-foreground shadow-none hover:text-foreground data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none any-pointer-coarse:min-w-11"
              >
                {rotulo}
              </TabsTrigger>
            ))}
          </TabsList>
          {celular ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0"
                  aria-label="Mais opções da Agenda"
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  className="min-h-11"
                  aria-current={view === "blocks" ? "true" : undefined}
                  onSelect={() => {
                    escolheuAba.current = true;
                    setView("blocks");
                  }}
                >
                  Bloqueios
                  {view === "blocks" ? (
                    <Check className="ml-auto h-4 w-4" aria-hidden="true" />
                  ) : null}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>

        {celular && (view === "lista" || view === "day") ? (
          <BarraDoDia
            dia={diaExibido}
            ehHoje={diaExibido === hoje}
            onDia={setDate}
            onHoje={() => setDate(hojeNaLoja(new Date(), fuso))}
            diaAnterior={somarDias(diaExibido, -1)}
            diaSeguinte={somarDias(diaExibido, 1)}
          >
            {/* o filtro fica fora da área da lista: sem reservar o lugar dele enquanto carrega, ele
                entrava junto com a lista e a empurrava 52 px (CLS). Loja de um profissional só: o
                espaço some quando a leitura termina */}
            {carregandoNoCelular ? (
              <div aria-hidden="true" className="h-11" />
            ) : erroDaGrade ? null : (
              <SeletorDeProfissional
                compacto
                profissionais={profissionaisDaGrade}
                valor={
                  view === "lista"
                    ? profissionalEscolhido
                    : (profissionalEscolhido ?? profissionaisDaGrade[0]?.id ?? null)
                }
                onChange={setProfissionalDoCelular}
                todos={view === "lista"}
              />
            )}
          </BarraDoDia>
        ) : null}

        <TabsContent value="lista" className="mt-4">
          {carregandoNoCelular ? (
            <EsqueletoDaAgenda formato="lista" />
          ) : erroDaGrade ? (
            erroDaGrade
          ) : (
            <div className="space-y-3">
              <ListaDoDia
                destacadoId={destacadoId}
                fuso={fuso}
                atendimentos={rows}
                profissionalId={profissionalEscolhido}
                onAbrir={setSelectedAppointmentId}
                onEncaixar={(profId, time) => {
                  setBookingSlot({ profId, time, encaixe: true });
                  setBookingOpen(true);
                }}
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="day" className="mt-4">
          {carregandoNoCelular ? (
            <EsqueletoDaAgenda formato="dia" />
          ) : erroDaGrade ? (
            erroDaGrade
          ) : (
            <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
              {/* a coluna vazia não pode parecer tela quebrada: diz de quem é o dia */}
              {celular &&
              profissionaisDoDia.length === 1 &&
              !rows.some((r) => r.professional_id === profissionaisDoDia[0].id) ? (
                <p className="text-sm text-muted-foreground">
                  {profissionaisDoDia[0].name} não tem atendimentos neste dia. Toque num horário ou
                  em &quot;Novo&quot; para agendar.
                </p>
              ) : null}
              {/* a grade e, logo abaixo dela, a legenda que a explica */}
              <div className="min-w-0 space-y-3">
                <TimelineDay
                  fuso={fuso}
                  destacadoId={destacadoId}
                  date={diaExibido}
                  startHour={dayHours.startHour}
                  endHour={dayHours.endHour}
                  professionals={profissionaisDoDia}
                  appointments={
                    rows.map((r) => ({
                      ...r,
                      client: r.client
                        ? {
                            ...r.client,
                            com_clube: !!r.client.id && clientesComClube.has(r.client.id),
                          }
                        : null,
                    })) as unknown as TimelineAppt[]
                  }
                  intervalo={intervaloDoDia}
                  clubeLigado={clubeLigado}
                  lojaId={shop?.id ?? null}
                  blocks={(
                    blocks as unknown as Array<{
                      id: string;
                      professional_id: string | null;
                      starts_at: string;
                      ends_at: string;
                      title: string;
                    }>
                  ).filter((b) => bloqueioNoDia(b, diaExibido, fuso))}
                  onSlotClick={(profId, time) => {
                    if (profId === "none") {
                      toast.error("Selecione um profissional válido para agendar.");
                      return;
                    }
                    setBookingSlot({ profId, time });
                    setBookingOpen(true);
                  }}
                  onApptClick={setSelectedAppointmentId}
                  onApptMove={async (apptId, profId, time) => {
                    const appt = rows.find((r) => r.id === apptId);
                    const lojaDoMovimento = shop?.id ?? null;
                    if (!appt || !lojaDoMovimento) return;
                    // mesmo dia que a grade carregou; a duração é a do atendimento,
                    // decidida no banco
                    const newStart = instanteNaLoja(diaExibido, time, fuso);
                    const targetProf = profId === "none" ? appt.professional_id : profId;
                    if (!targetProf) {
                      toast.error("Selecione um profissional válido para mover.");
                      return;
                    }
                    if (!mountedRef.current || lojaVivaRef.current !== lojaDoMovimento) {
                      toast.error(
                        "O estabelecimento mudou no meio da operação. O agendamento não foi movido.",
                      );
                      return;
                    }
                    tentativaDeMoverRef.current += 1;
                    await moverNoBanco({
                      apptId,
                      targetProf,
                      inicio: newStart.toISOString(),
                      loja: lojaDoMovimento,
                      tentativa: tentativaDeMoverRef.current,
                      confirmados: { google: false, expediente: false, intervalo: false },
                      visto: { profissional: appt.professional_id, inicio: appt.starts_at },
                    });
                  }}
                />
                <LegendaDaAgenda />
              </div>
              <AgendaSidePanel
                fuso={fuso}
                shopId={shop?.id}
                date={diaExibido}
                setDate={setDate}
                appointments={rows as unknown as TimelineAppt[]}
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="week" className="mt-4">
          {loading ? (
            <EsqueletoDaAgenda formato="semana" />
          ) : erroDaGrade ? (
            erroDaGrade
          ) : celular ? (
            <div className="space-y-3">
              <SeletorDeProfissional
                profissionais={profissionaisDaGrade}
                valor={profissionalEscolhido}
                onChange={setProfissionalDoCelular}
                todos
              />
              <SemanaEmLista
                fuso={fuso}
                atendimentos={rows}
                semanaISO={week.weekStartISO}
                profissionalId={profissionalEscolhido}
                onAbrir={setSelectedAppointmentId}
              />
            </div>
          ) : (
            <WeekView
              fuso={fuso}
              appointments={rows as unknown as WeekAppt[]}
              weekStartISO={week.weekStartISO}
              shopId={shop?.id ?? ""}
              startHour={weekHours.startHour}
              endHour={weekHours.endHour}
              onReload={load}
              onApptClick={setSelectedAppointmentId}
              onSlotClick={(dia, hora) => {
                /*
                 * O novo agendamento precisa de profissional e a Semana não tem
                 * coluna por profissional: com um só, abre direto; com mais de
                 * um, leva ao Dia daquela data, onde cada coluna é um profissional.
                 */
                if (professionals.length === 0) {
                  // sem profissional (ainda carregando ou loja sem nenhum): a
                  // mesma mensagem do "Novo agendamento" do topo
                  toast.error(
                    cadastroFalhou?.profissionais
                      ? "Não foi possível carregar os profissionais. Use Tentar de novo no aviso acima."
                      : "Cadastre um profissional para agendar.",
                  );
                  return;
                }
                // dia fechado, fora do expediente e loja sem horário seguem para o
                // diálogo, como no Dia e no "Novo": o banco decide e o aviso pede a
                // confirmação da equipe (ou mostra o caminho por papel)
                setDate(dia);
                if (professionals.length === 1) {
                  setBookingSlot({ profId: professionals[0].id, time: hora });
                  setBookingOpen(true);
                  return;
                }
                setView("day");
                toast.info(`Escolha o profissional na coluna do dia, às ${hora}.`);
              }}
            />
          )}
        </TabsContent>

        <TabsContent value="mes" className="mt-4">
          {loading || !shop ? (
            <EsqueletoDaAgenda formato="mes" />
          ) : erroDaGrade ? (
            erroDaGrade
          ) : (
            <MonthView
              fuso={fuso}
              mesISO={mesExibido}
              appointments={rows.map((r) => ({ starts_at: r.starts_at, status: r.status }))}
              onSelectDay={(iso) => {
                setDate(iso);
                setView("day");
              }}
            />
          )}
        </TabsContent>

        <TabsContent value="kanban" className="mt-4">
          {loading ? (
            <EsqueletoDaAgenda formato="situacao" />
          ) : erroDaGrade ? (
            erroDaGrade
          ) : (
            <KanbanView
              fuso={fuso}
              rows={rows}
              onUpdate={updateStatus}
              onChegou={registrarChegada}
            />
          )}
        </TabsContent>

        <TabsContent value="blocks" className="mt-4 space-y-4">
          {shop && (
            <Ausencias
              shopId={shop.id}
              fuso={fuso}
              profissionais={professionals}
              onMudou={loadBlocks}
            />
          )}
          {shop && (
            <BlocksPanel
              fuso={fuso}
              shopId={shop.id}
              blocks={blocks}
              professionals={professionals}
              onChange={loadBlocks}
              onVerDia={(dia) => {
                setDate(dia);
                setView("day");
              }}
            />
          )}
        </TabsContent>
      </Tabs>

      {/* o detalhe sobe como folha inferior no celular (o polegar alcança as ações) e segue como
          caixa no desktop; o conteúdo é o mesmo */}
      {celular ? (
        <Sheet
          open={selectedAppointment !== null}
          onOpenChange={(open) => {
            if (!open) setSelectedAppointmentId(null);
          }}
        >
          <SheetContent
            side="bottom"
            className="max-h-[90dvh] overflow-y-auto rounded-t-xl px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-3"
          >
            <div aria-hidden="true" className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-muted" />
            <SheetHeader>
              <SheetTitle>Detalhes do atendimento</SheetTitle>
              <SheetDescription>
                Confira os dados e escolha a próxima ação para este agendamento.
              </SheetDescription>
            </SheetHeader>
            {detalheDoAtendimento}
          </SheetContent>
        </Sheet>
      ) : (
        <Dialog
          open={selectedAppointment !== null}
          onOpenChange={(open) => {
            if (!open) setSelectedAppointmentId(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Detalhes do atendimento</DialogTitle>
              <DialogDescription>
                Confira os dados e escolha a próxima ação para este agendamento.
              </DialogDescription>
            </DialogHeader>
            {detalheDoAtendimento}
          </DialogContent>
        </Dialog>
      )}

      {fichaAberta && fichaAberta.loja === shop?.id && (
        <FichaDoClienteDialog
          fuso={fuso}
          shopId={fichaAberta.loja}
          ramos={shop?.ramos}
          fichaId={fichaAberta.id}
          gerencia={gerencia && fichaAberta.loja === shop?.id}
          onOpenChange={(aberto) => !aberto && setFichaAberta(null)}
          onSalva={() => void loadRef.current()}
        />
      )}

      <QuickBookingDialog
        fuso={fuso}
        open={bookingOpen}
        onOpenChange={setBookingOpen}
        telefoneInicial={bookingSlot.telefone ?? null}
        encaixe={bookingSlot.encaixe}
        retorno={bookingSlot.retorno}
        shopId={shop?.id}
        date={diaExibido}
        professionalId={bookingSlot.profId || null}
        startTime={bookingSlot.time}
        onCreated={load}
        professionals={professionals}
        onProfessionalChange={(profId) => setBookingSlot((atual) => ({ ...atual, profId }))}
      />
    </div>
  );
}

function KanbanView({
  rows,
  onUpdate,
  onChegou,
  fuso,
}: {
  fuso: string;
  rows: Row[];
  onUpdate: (id: string, s: AppointmentStatus) => void;
  onChegou: (id: string) => void | Promise<void>;
}) {
  const doRamo = useTextoDoRamo();
  return (
    <div className="grid gap-3 grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
      {KANBAN_COLUMNS.map((col) => {
        const items = rows.filter((r) => toUiStatus(r.status, r.checked_in_at) === col.status);
        return (
          <div key={col.status} className="rounded-md border border-border bg-muted/30 p-2">
            <div className="flex items-center justify-between px-2 py-1">
              <h3 className="font-semibold text-sm">{col.label}</h3>
              <Badge variant="outline">{items.length}</Badge>
            </div>
            <div className="space-y-2 mt-2 min-h-[200px]">
              {items.map((a) => (
                <Card
                  key={a.id}
                  className="p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  role="group"
                  aria-label={`${formatTimeBR(a.starts_at, fuso)}, ${quemNoHorario(a, doRamo("Cliente")).rotulo}, ${col.label}`}
                  data-atendimento={a.id}
                  tabIndex={-1}
                >
                  <div className="font-medium">
                    {formatTimeBR(a.starts_at, fuso)},{" "}
                    {quemNoHorario(a, doRamo("Cliente")).principal}
                  </div>
                  {quemNoHorario(a, doRamo("Cliente")).por && (
                    <div className="text-xs text-muted-foreground">
                      por {quemNoHorario(a, doRamo("Cliente")).por}
                    </div>
                  )}
                  <div className="text-xs text-muted-foreground">
                    {a.service?.name}, {precoDoAtendimento(a)}
                  </div>
                  <AcoesDoAtendimento
                    fuso={fuso}
                    className="mt-2"
                    semMenu
                    atendimento={{
                      status: a.status,
                      checked_in_at: a.checked_in_at,
                      starts_at: a.starts_at,
                      clientName: a.client?.name,
                    }}
                    onAcao={(acao) => {
                      if (acao === "confirmar") onUpdate(a.id, "confirmed");
                      else if (acao === "chegou") void onChegou(a.id);
                      else if (acao === "concluir") onUpdate(a.id, "completed");
                    }}
                  />
                </Card>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ApptCard({
  a,
  onUpdate,
  mostrarPagamento = false,
  onFaltaDesfeita,
  onSerieCriada,
  podePedirAvaliacaoDeNovo = false,
  onAvaliacaoPedida,
  onFaltaValorFinal,
  onRemarcado,
  onIncerto,
  onChegou,
  onMarcarRetorno,
  lojaId,
  fuso,
}: {
  a: Row;
  fuso: string;
  onUpdate: (id: string, s: AppointmentStatus) => void;
  /** Só no detalhe: na lista seria uma consulta por cartão. */
  mostrarPagamento?: boolean;
  /** Só no detalhe: liga o "Desfazer falta" (dona/gerência; o banco decide). */
  onFaltaDesfeita?: () => void;
  /** Só no detalhe: liga o "Repetir" (a série entrou; o banco decide quem pode). */
  onSerieCriada?: () => void;
  /** Só no detalhe: a gestão pede a avaliação de novo (o servidor também recusa quem não é). */
  podePedirAvaliacaoDeNovo?: boolean;
  /** Só no detalhe: o pedido mudou a marca; a grade é relida. */
  onAvaliacaoPedida?: () => void;
  /** Só no detalhe: liga o "Abrir comanda"; sem valor final, a tela o pede antes. */
  onFaltaValorFinal?: (appointmentId: string) => void;
  /** Só no detalhe: liga o "Remarcar" (dia e horário novos; o banco decide quem pode). */
  onRemarcado?: () => void;
  /** Só no detalhe: o "Remarcar" perdeu a resposta; a grade é relida. */
  onIncerto?: () => void;
  /** Só no detalhe: o "Chegou" da equipe (o mesmo caminho do Hoje). */
  onChegou?: (id: string) => void | Promise<void>;
  /** Só no detalhe: liga o "Marcar retorno" (abre o agendamento no dia de volta). */
  onMarcarRetorno?: (dia: string) => void;
  lojaId?: string;
}) {
  const doRamo = useTextoDoRamo();
  const descricao = `${a.client?.name ?? doRamo("Cliente")} às ${formatTimeBR(a.starts_at, fuso)}${
    a.service?.name ? ` (${a.service.name})` : ""
  }`;
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="font-medium">
            {formatTimeBR(a.starts_at, fuso)} às {formatTimeBR(a.ends_at, fuso)},{" "}
            {a.service?.name ?? "Serviço"}
          </div>
          <div className="text-sm text-muted-foreground">
            {a.client?.name ?? doRamo("Cliente")}
            {a.client?.phone ? `, ${a.client.phone}` : ""}
          </div>
          <AtendidoDoHorario
            nome={a.atendido_nome}
            confirmadoEm={a.atendido_declaracao_em}
            fichaLegivel={a.client != null}
            fuso={fuso}
          />
          <div className="text-sm mt-1">{precoDoAtendimento(a)}</div>
          {mostrarPagamento ? (
            <PedidoDeAvaliacao
              appointmentId={a.id}
              status={a.status}
              pedidoEm={a.survey_sent_at}
              podePedirDeNovo={podePedirAvaliacaoDeNovo}
              fuso={fuso}
              onPedido={onAvaliacaoPedida}
            />
          ) : null}
          {mostrarPagamento ? (
            <RetornoSugerido
              key={a.id}
              appointmentId={a.id}
              status={a.status}
              descricao={descricao}
              onMarcar={onMarcarRetorno}
            />
          ) : null}
          {mostrarPagamento ? (
            <div className="mt-2">
              <PagamentoDoAgendamento appointmentId={a.id} situacao={a.status} />
              <ComprovanteDaEquipe key={a.id} appointmentId={a.id} />
              <SessaoDaEquipe agendamentoId={a.id} situacao={a.status} preco={a.price} />
            </div>
          ) : null}
        </div>
        <div className="flex flex-col items-end gap-2">
          <StatusBadge status={a.status} />
          <RemarcadoPeloCliente
            fuso={fuso}
            status={a.status}
            em={a.rescheduled_at}
            por={a.rescheduled_by}
          />
          <CanceladoPeloCliente
            fuso={fuso}
            status={a.status}
            motivo={a.cancellation_reason}
            em={a.cancelled_at}
          />
          <PresencaDoCliente
            encerrado={encerrado(a.status)}
            confirmadoEm={a.client_confirmed_at}
            lembradoEm={a.reminder_24h_sent_at ?? a.reminder_2h_sent_at}
            inicio={a.starts_at}
          />
          {/* a tabela única por situação: UMA ação principal, as secundárias e o "⋯" */}
          <AcoesDoAtendimento
            fuso={fuso}
            className="justify-end"
            atendimento={{
              status: a.status,
              checked_in_at: a.checked_in_at,
              starts_at: a.starts_at,
              clientName: a.client?.name,
            }}
            onAcao={(acao) => {
              if (acao === "confirmar") void onUpdate(a.id, "confirmed");
              else if (acao === "chegou") void onChegou?.(a.id);
              else if (acao === "concluir") void onUpdate(a.id, "completed");
              else if (acao === "faltou") void onUpdate(a.id, "no_show");
              else if (acao === "cancelar") void onUpdate(a.id, "canceled");
            }}
            secundaria={(acao) => {
              if (acao === "remarcar")
                return onRemarcado ? (
                  <>
                    <RemarcarAtendimento
                      fuso={fuso}
                      appointmentId={a.id}
                      profissionalId={a.professional_id}
                      lojaId={lojaId}
                      inicio={a.starts_at}
                      descricao={descricao}
                      onRemarcado={onRemarcado}
                      onIncerto={onIncerto}
                    />
                    <RemarcarAtendimento
                      fuso={fuso}
                      trocar
                      appointmentId={a.id}
                      profissionalId={a.professional_id}
                      lojaId={lojaId}
                      inicio={a.starts_at}
                      descricao={descricao}
                      onRemarcado={onRemarcado}
                      onIncerto={onIncerto}
                    />
                  </>
                ) : null;
              if (acao === "trocar-servico")
                return onRemarcado && lojaId && a.professional_id && a.service?.id ? (
                  <TrocarServico
                    fuso={fuso}
                    appointmentId={a.id}
                    lojaId={lojaId}
                    profissional={{
                      id: a.professional_id,
                      name: a.professional?.name ?? "Este profissional",
                    }}
                    servicoAtual={a.service.id}
                    descricao={descricao}
                    onTrocado={onRemarcado}
                    onReler={onIncerto}
                  />
                ) : null;
              if (acao === "qr") return <QrDoCheckin appointmentId={a.id} />;
              if (acao === "comanda")
                return lojaId && onFaltaValorFinal ? (
                  <AbrirComanda
                    shopId={lojaId}
                    appointmentId={a.id}
                    descricao={`${a.client?.name ?? doRamo("cliente")} às ${formatTimeBR(a.starts_at, fuso)}`}
                    onFaltaValorFinal={onFaltaValorFinal}
                  />
                ) : null;
              if (acao === "desfazer-falta")
                return onFaltaDesfeita ? (
                  <DesfazerFalta
                    appointmentId={a.id}
                    descricao={descricao}
                    onDesfeita={onFaltaDesfeita}
                  />
                ) : null;
              if (acao === "desfazer-chegada")
                return onFaltaDesfeita ? (
                  <DesfazerChegada
                    appointmentId={a.id}
                    descricao={descricao}
                    onDesfeita={onFaltaDesfeita}
                  />
                ) : null;
              return null;
            }}
          />
          {onSerieCriada && !encerrado(a.status) && !a.recurrence_rule && a.price > 0 && (
            <RepetirAtendimento
              appointmentId={a.id}
              descricao={descricao}
              onCriadas={onSerieCriada}
              fuso={fuso}
            />
          )}
        </div>
      </div>
    </Card>
  );
}

function StatusBadge({ status }: { status: AppointmentStatus }) {
  const map: Record<
    AppointmentStatus,
    { label: string; variant: "default" | "secondary" | "destructive" | "outline" }
  > = {
    pending: { label: "Pendente", variant: "outline" },
    confirmed: { label: "Confirmado", variant: "secondary" },
    completed: { label: "Concluído", variant: "default" },
    canceled: { label: "Cancelado", variant: "destructive" },
    no_show: { label: "Faltou", variant: "destructive" },
  };
  const { label, variant } = map[status];
  return <Badge variant={variant}>{label}</Badge>;
}
