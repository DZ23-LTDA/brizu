import { AvisoAoCliente } from "@/components/comunicados/aviso-ao-cliente";
import { vibrar } from "@/lib/infra/vibrar";
import { registrarHorarioMarcado } from "@/lib/infra/convite-instalar";
import { buscarEstadoDiasFechados } from "@/lib/agenda/expediente/dias-fechados.functions";
import {
  dataEfetivaDoRascunho,
  duracaoDoRascunho,
  instanteDoRascunho,
  lojaNaoAbre,
  rascunhoComDataRuim,
  rascunhoProntoParaConfirmar,
} from "@/lib/comum/data-do-rascunho";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { ChevronLeft, Loader2, Scissors } from "lucide-react";
import {
  carregarEquipe,
  quemFaz,
  servicosDaEquipe,
  type MembroDaEquipe,
} from "@/components/booking-wizard/equipe";
import { format } from "date-fns";
import { toast } from "@/lib/aviso";

import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";
import { AvisoDeVaga } from "@/components/booking-wizard/aviso-de-vaga";
import { useSessaoDoAgendar } from "@/components/booking-wizard/sessao-do-agendar";
import { logger } from "@/lib/infra/logger";
import { useFocarTituloDaEtapa } from "@/lib/focar-titulo-da-etapa";
import { carregarFontesAdiadas } from "@/lib/fontes-adiadas";
import { diaJaPassou, formatTimeLocal, fusoValido, hojeNoFuso } from "@/lib/comum/datetime";
import { contatosDaLoja, enderecoEscrito } from "@/lib/loja/contato-loja";
import { veioDoWhatsApp } from "@/lib/atendimento/origem-whatsapp";
import { type Slot } from "@/lib/slots";
import { contarPassoDoAgendamento } from "@/lib/agendar-passos";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { Professional, Service, Shop } from "@/integrations/supabase/types-helpers";
import { VitrineCabecalho, VitrineRodape } from "@/components/vitrine/vitrine-isolada";
import { seoMeta } from "@/lib/conteudo/seo";
import { getBarberCatalogProfile } from "@/lib/loja/barber-catalog.server";
import { adiantarPolitica } from "@/lib/loja/politica-em-cache";
import {
  lerPrecosPublicos,
  servicoComValor,
  type PrecoPublico,
} from "@/lib/agenda/precos-publicos";
import { lerCatalogoParaAgendar } from "@/lib/loja/catalogo-para-agendar";

import { BarraDePassos, BookingProgress } from "@/components/booking-wizard/BookingProgress";
import { EsqueletoDeCartoes } from "@/components/booking-wizard/Esqueletos";
import {
  camposTrocaveis,
  planoDaTroca,
  textoDoPasso,
  passoVisivel,
  totalDePassos,
  type CampoDoResumo,
} from "@/components/booking-wizard/passos";
import { criarTentativa } from "@/components/booking-wizard/tentativa";
import { adiantarPassoDeDadosQuandoOcioso } from "@/components/booking-wizard/carregar-passo-de-dados";
import { PassoDeDadosSobDemanda } from "@/components/booking-wizard/PassoDeDadosSobDemanda";
import {
  diasOferecidos,
  criarHorariosAdiantados,
  pedidosAdiantados,
} from "@/components/booking-wizard/horarios-adiantados";
import {
  esquecerPagamentoPendente,
  guardarPagamentoPendente,
  lerPagamentoPendente,
  PAGAMENTO_PENDENTE_MUDOU,
  type PagamentoPendente,
  CHAVE_DO_RASCUNHO,
  guardarEscolhaDoEnvio,
} from "@/components/booking-wizard/pagamento-pendente";
import {
  StepService,
  StepProfessional,
  StepDate,
  StepTime,
  type DadosDigitados,
  type EnvioEmCurso,
  type RespostaDeHorarios,
} from "@/components/booking-wizard/BookingWizardSteps";
import {
  dadosDoNovoAgendamento,
  type ContatoGuardado,
} from "@/components/booking-wizard/contato-da-reserva";
import { useServerFn } from "@tanstack/react-start";
import { getPublicAvailability } from "@/lib/availability.functions";
import {
  ConfirmationScreen,
  type BookingConfirmationData,
} from "@/components/booking-wizard/BookingConfirmation";
import type { Step, BookingDraft } from "@/components/booking-wizard/types";
import {
  dataEmDiaFechado,
  decidirPedidoDeConfirmacao,
  etapaSemData,
} from "@/components/booking-wizard/decisoes-do-assistente";
import {
  rascunhoAposHorarioOcupado,
  recomecarContexto,
  voltarPorHorarioOcupado,
} from "@/components/booking-wizard/horario-ocupado";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { lerDiaDoLink, lerEscolhaDoLink, lerRetornoDoLink } from "@/lib/link-de-agendamento";
import { abrirRetorno } from "@/lib/loja/abrir-retorno.functions";

/** Referência estável: evita reexecutar o carregamento a cada render. */
const SEM_DIAS_FECHADOS: readonly number[] = [];
/** Depois disto, o "Voltar" volta mesmo sem resposta do envio. */
const LIMITE_DO_VOLTAR_MS = 30_000;
/** O convite de retorno só adianta uma escolha: sem resposta nisto, a página abre como sempre. */
const LIMITE_DO_RETORNO_MS = 4_000;
/** Um aviso só: a escolha seguinte o tira da tela. */
const AVISO_DE_SERVICO = "erro-ao-escolher-servico";

/**
 * Os dados do loader são auxiliares (prévia do link, contato, dias fechados):
 * uma leitura pendurada aqui prenderia a rota antes de a tela existir, sem
 * "Tentar de novo". Passado o limite, segue sem eles e a tela decide.
 */
const LIMITE_LOADER_MS = 8_000;
function comLimite<T>(promessa: Promise<T>, ms = LIMITE_LOADER_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rejeitar) => {
    timer = setTimeout(() => rejeitar(new Error("tempo esgotado no loader")), ms);
  });
  return Promise.race([promessa, limite]).finally(() => clearTimeout(timer));
}

export const Route = createFileRoute("/agendar/$shopSlug")({
  // Só para a prévia do link (WhatsApp/redes): nome e foto reais da empresa.
  // Se o perfil não estiver publicado, a prévia fica genérica e a tela segue igual.
  loader: async ({ params }) => {
    // As leituras correm juntas: o pior caso é um limite, não a soma deles.
    const slugValido = /^[a-z0-9-]{1,160}$/.test(params.shopSlug);
    const [dias, perfil, vitrine] = await Promise.allSettled([
      slugValido
        ? comLimite(buscarEstadoDiasFechados({ data: { slug: params.shopSlug } }))
        : Promise.resolve({ dias: [] as number[], incerto: false }),
      slugValido
        ? comLimite(getBarberCatalogProfile({ data: { slug: params.shopSlug } }))
        : Promise.resolve(null),
      // só no servidor: numa navegação dentro do app a tela carrega como sempre,
      // sem segurar a troca de página
      slugValido && typeof window === "undefined"
        ? lerCatalogoParaAgendar(params.shopSlug)
        : Promise.resolve(null),
    ]);
    const catalogo = vitrine.status === "fulfilled" ? vitrine.value : null;
    // Dias fechados: na dúvida volta [] (a etapa de horário decide), mas a tela
    // sabe que não foram confirmados e avisa, em vez de afirmar "tudo aberto".
    // Incerto: a leitura falhou no cliente (rejeitou, passou do limite) OU o
    // servidor não confirmou (erro do banco, tempo, limite por IP).
    const valor = dias.status === "fulfilled" ? dias.value : null;
    // formato validado: resposta inesperada também conta como não confirmada
    const confirmado = !!valor && valor.incerto === false && Array.isArray(valor.dias);
    const diasFechados = confirmado ? valor.dias : [];
    const diasFechadosIncertos = !confirmado;
    // datas que abrem apesar do dia da semana; o campo só existe quando há alguma
    const abertas =
      confirmado && "abertas" in valor && Array.isArray(valor.abertas)
        ? { datasAbertas: valor.abertas as string[] }
        : {};
    if (diasFechadosIncertos) {
      logger.warn(
        "[agendar] dias fechados não confirmados no loader",
        dias.status === "rejected" ? dias.reason : "servidor não confirmou",
      );
    }
    if (perfil.status === "rejected") {
      // sem perfil público a tela perde o contato da empresa; registrar para não falhar em silêncio
      logger.warn("[agendar] perfil público da empresa indisponível no loader", perfil.reason);
      return {
        nome: null,
        imagem: null,
        telefone: null,
        perfilIncerto: true,
        diasFechados,
        ...abertas,
        diasFechadosIncertos,
        catalogo,
      };
    }
    const profile = perfil.value;
    return profile
      ? {
          nome: profile.name,
          imagem: profile.image_url,
          telefone: profile.phone,
          perfilIncerto: false,
          diasFechados,
          ...abertas,
          diasFechadosIncertos,
          catalogo,
        }
      : {
          nome: null,
          imagem: null,
          telefone: null,
          perfilIncerto: false,
          diasFechados,
          ...abertas,
          diasFechadosIncertos,
          catalogo,
        };
  },
  head: ({ params, loaderData }) => {
    const shopName =
      loaderData?.nome ??
      params.shopSlug
        .split("-")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
    return seoMeta({
      ...(loaderData?.imagem ? { image: loaderData.imagem } : {}),
      title: `Agendar Horário em ${shopName} — Brizu`,
      description: `Agende seu horário online em ${shopName} pelo Brizu. Simples, rápido e com confirmação automática via WhatsApp.`,
      path: `/agendar/${params.shopSlug}`,
      // Fluxo de agendamento: conteúdo quase igual ao da página da empresa
      // (/$slug), que é a que deve aparecer na busca. Só o canonical aponta
      // para ela (o Google não recomenda somar noindex a canonical para outra
      // página); o og:url continua sendo este link, para a prévia levar ao fluxo.
      canonicalPath: `/${params.shopSlug}`,
    });
  },
  component: BookingWizard,
});

/** Aba parada: depois disto a equipe do HTML pode ter mudado. */
const VALIDADE_DOS_ADIANTADOS_MS = 60_000;

function readBookingDraft(shopSlug: string): BookingDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(CHAVE_DO_RASCUNHO);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BookingDraft>;
    return parsed.shopSlug === shopSlug && typeof parsed.shopId === "string"
      ? (parsed as BookingDraft)
      : null;
  } catch {
    return null;
  }
}

function textoDoRascunho(): string | null {
  try {
    return window.sessionStorage.getItem(CHAVE_DO_RASCUNHO);
  } catch {
    return null;
  }
}

function writeBookingDraft(draft: BookingDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(CHAVE_DO_RASCUNHO, JSON.stringify(draft));
  } catch {
    // Aba privada, cota cheia ou armazenamento bloqueado: o agendamento segue
    // sem rascunho (só não é retomado se a pessoa recarregar a página).
  }
}

/**
 * Data e horário descartados na tela também saem do rascunho (G6, Parte C c):
 * senão um reload devolveria o cliente a um horário que ele já trocou.
 */
function esquecerHorarioDoRascunho(shopSlug: string, opcoes: { tambemData?: boolean } = {}) {
  const rascunho = readBookingDraft(shopSlug);
  if (!rascunho) return;
  writeBookingDraft({ ...rascunho, time: null, ...(opcoes.tambemData ? { date: null } : {}) });
}

/** Recarregar ou voltar no navegador: o que a pessoa já mudou vale mais que o link. */
function paginaRevisitada(): boolean {
  const [entrada] = window.performance?.getEntriesByType?.("navigation") ?? [];
  const tipo = (entrada as PerformanceNavigationTiming | undefined)?.type;
  return tipo === "reload" || tipo === "back_forward";
}

function clearBookingDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(CHAVE_DO_RASCUNHO);
  } catch {
    // armazenamento bloqueado: nada a limpar
  }
}

type ErroCarga = {
  tipo: "indisponivel" | "falha";
  mensagem: string;
  /** Contato da própria empresa, quando a loja existe mas ainda não atende online. */
  contato?: { whatsapp: string | null; telefone: string | null };
};

function BookingWizard() {
  const { shopSlug } = Route.useParams();
  const dadosRota = Route.useLoaderData();
  /*
   * Estável pelo CONTEÚDO: cada execução do loader devolve um array novo, e os
   * efeitos de carga dependem destes dias. Sem isso, um loader que termina
   * depois (nova tentativa, revalidação) refazia a carga da loja e devolvia o
   * cliente a uma etapa anterior no meio da escolha.
   */
  const chaveDiasFechados = (dadosRota?.diasFechados ?? SEM_DIAS_FECHADOS).join(",");
  const diasFechados = useMemo<readonly number[]>(
    () => (chaveDiasFechados ? chaveDiasFechados.split(",").map(Number) : SEM_DIAS_FECHADOS),
    [chaveDiasFechados],
  );
  const chaveDatasAbertas = (
    dadosRota && "datasAbertas" in dadosRota ? (dadosRota.datasAbertas ?? []) : []
  ).join(",");
  const datasAbertas = useMemo<readonly string[]>(
    () => (chaveDatasAbertas ? chaveDatasAbertas.split(",") : []),
    [chaveDatasAbertas],
  );
  // perfil público da loja (catálogo): existe mesmo quando ela ainda não aparece para agendamento
  const nomePublico = dadosRota?.nome ?? null;
  const telefonePublico = dadosRota?.telefone ?? null;
  /*
   * Lido por ref, fora das dependências da carga: uma revalidação do loader que
   * mude o perfil (inclusive para null por timeout) não pode refazer a carga da
   * loja e devolver o cliente a uma etapa anterior. Na nova tentativa o loader
   * termina ANTES de a carga recomeçar, então a ref já tem o valor novo.
   */
  const perfilIncerto = dadosRota?.perfilIncerto === true;
  const perfilPublicoRef = useRef({
    nome: nomePublico,
    telefone: telefonePublico,
    incerto: perfilIncerto,
  });
  useEffect(() => {
    perfilPublicoRef.current = {
      nome: nomePublico,
      telefone: telefonePublico,
      incerto: perfilIncerto,
    };
  }, [nomePublico, telefonePublico, perfilIncerto]);
  // Mesmo motivo: dias fechados que mudam numa revalidação (incerto -> confirmado)
  // não podem refazer a carga e apagar a escolha em curso; a etapa de data lê o valor novo.
  const diasFechadosRef = useRef(diasFechados);
  const datasAbertasRef = useRef(datasAbertas);
  useEffect(() => {
    diasFechadosRef.current = diasFechados;
    datasAbertasRef.current = datasAbertas;
  }, [diasFechados, datasAbertas]);
  // o que veio pronto no HTML; lido só na montagem
  const [doServidor] = useState(() => dadosRota?.catalogo ?? null);
  // vale uma vez: depois de trocar de loja, a mesma loja é relida da rede
  const catalogoVencido = useRef(false);
  // "Agendar de novo": a escolha da URL é aplicada uma vez por abertura da tela
  const linkAplicado = useRef(false);
  // os profissionais do HTML valem para o primeiro toque, no começo da tela e se
  // nada foi lido da rede depois deles; fora disso, consulta
  const adiantadosUsados = useRef(false);
  const [montadaEm] = useState(() => Date.now());
  // HTML pronto e rascunho sendo aplicado: a lista fica na tela, sem aceitar toque
  const [restaurando, setRestaurando] = useState(false);
  const [step, setStep] = useState<Step>(1);
  const areaDaEtapa = useRef<HTMLElement>(null);
  useFocarTituloDaEtapa(areaDaEtapa, step);
  const [shop, setShop] = useState<Shop | null>(doServidor?.shop ?? null);
  const [shopLoading, setShopLoading] = useState(!doServidor);
  const [shopError, setShopError] = useState<ErroCarga | null>(null);
  // as fontes da marca entram depois que a tela hidratou e saiu do carregamento
  // (lista de serviços, erro ou rascunho): este efeito roda depois dos filhos, já
  // com o clique do React nos botões (src/lib/fontes-adiadas.ts)
  useEffect(() => {
    if (!shopLoading) void carregarFontesAdiadas();
  }, [shopLoading]);
  // muda a cada "Tentar de novo" e refaz a carga da loja
  const [tentativa, setTentativa] = useState(0);
  const router = useRouter();
  // nova tentativa refaz também o loader: perfil público (contato) e dias fechados
  // perdidos por timeout ou falha passageira voltam sem precisar recarregar a página
  // primeiro o loader termina, depois a carga da loja recomeça: uma só carga por
  // clique, e nenhum resultado atrasado do loader reinicia a tela depois
  const [tentando, setTentando] = useState(false);
  const tentarDeNovo = useCallback(async () => {
    setTentando(true);
    try {
      await router.invalidate({ filter: (m) => m.routeId === Route.id });
    } catch (e) {
      logger.warn("[agendar] não foi possível refazer o loader", e);
    } finally {
      setTentando(false);
      setTentativa((t) => t + 1);
    }
  }, [router]);

  const [services, setServices] = useState<Service[]>(doServidor?.services ?? []);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [precos, setPrecos] = useState<PrecoPublico[]>(doServidor?.precos ?? []);
  const [servicoEscolhido, setService] = useState<Service | null>(null);
  const [professional, setProfessional] = useState<Professional | null>(null);
  // o preço e a duração de quem vai atender; daqui para baixo a tela só usa este
  const service = useMemo(
    () => servicoEscolhido && servicoComValor(servicoEscolhido, precos, professional?.id),
    [servicoEscolhido, precos, professional],
  );
  const [date, setDate] = useState<Date | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  // Os caminhos de login só PEDEM a volta à confirmação; quem decide é o efeito
  // abaixo, com o estado atual de horário, profissional e serviço (a etapa 6 só
  // se desenha com eles). Sem isso, um login logo depois de uma troca de escolha
  // podia abrir a confirmação com a escolha já descartada (TEC-15).
  const [pedeConfirmacao, setPedeConfirmacao] = useState(false);
  const [confirmation, setConfirmation] = useState<BookingConfirmationData | null>(null);
  // lido na abertura; só aparece na tela final, que é do navegador
  const [veioDeLa] = useState(
    () =>
      typeof window !== "undefined" && veioDoWhatsApp(window.location.search, document.referrer),
  );
  // F16: o horário foi ocupado ao confirmar. O aviso fica na etapa de horário até
  // a pessoa escolher outro; o que ela digitou volta preenchido (só na memória).
  const [horarioOcupado, setHorarioOcupado] = useState(false);
  const [dadosDigitados, setDadosDigitados] = useState<DadosDigitados | null>(null);
  // D1: o contato da reserva que acabou de sair, para "Fazer novo agendamento" não pedir
  // tudo de novo. Só na memória da página: nada no endereço nem guardado no aparelho.
  const [contatoDaReserva, setContatoDaReserva] = useState<ContatoGuardado | null>(null);
  // só o botão "Fazer novo agendamento" usa o contato; outro caminho começa do zero
  const [novoDepoisDaReserva, setNovoDepoisDaReserva] = useState(false);
  // outro estabelecimento na mesma página: o contato da reserva anterior some
  useEffect(() => {
    setContatoDaReserva(null);
    setNovoDepoisDaReserva(false);
  }, [shopSlug]);
  // "sem preferência" de profissional: escolher o horário fixa um profissional;
  // se esse horário for ocupado, a volta mostra de novo os horários de todos
  const [semPreferencia, setSemPreferencia] = useState(false);
  // trocou o serviço ou o profissional: os dados do conflito somem (ver a função)
  const novoAgendamento = () =>
    recomecarContexto({
      apagarDados: () => setDadosDigitados(null),
      desligarAviso: () => setHorarioOcupado(false),
      esquecerSemPreferencia: () => setSemPreferencia(false),
    });
  // a resposta de uma escolha de serviço antiga não mexe em nada (ver criarTentativa)
  const [escolhaDeServico] = useState(criarTentativa);
  useEffect(
    () => () => {
      escolhaDeServico.invalidar();
      toast.dismiss(AVISO_DE_SERVICO);
    },
    [shopSlug, escolhaDeServico],
  );
  // envio em curso: o "Voltar" espera a resposta (TEC-23)
  const [enviando, setEnviando] = useState(false);
  const [envios] = useState(criarTentativa);
  const [pagamentoPendente, setPagamentoPendente] = useState<PagamentoPendente | null>(null);
  // a resposta atrasada pode vir de outra instância da tela: ela avisa pela página
  // a política de cancelamento é pedida já na abertura: quando o cliente chega ao passo de
  // dados o bloco entra pronto, sem salto de layout (falha aqui não faz nada: o bloco tenta de novo)
  useEffect(() => {
    if (/^[a-z0-9-]{1,160}$/.test(shopSlug)) void adiantarPolitica(shopSlug).catch(() => undefined);
  }, [shopSlug]);
  useEffect(() => {
    const ler = () => setPagamentoPendente(lerPagamentoPendente(shopSlug));
    ler();
    window.addEventListener(PAGAMENTO_PENDENTE_MUDOU, ler);
    return () => window.removeEventListener(PAGAMENTO_PENDENTE_MUDOU, ler);
  }, [shopSlug]);
  // contagem anônima do funil: sai com o navegador ocioso, uma vez por aba e loja
  const lojaDaContagem = shop?.id;
  useEffect(() => {
    contarPassoDoAgendamento(lojaDaContagem, "booking_started");
  }, [lojaDaContagem]);
  const iniciarEnvio = (): EnvioEmCurso => {
    const aindaOMaisNovo = envios.iniciar();
    // o rascunho guarda de qual envio é: escolha nova ou envio novo o trocam
    const idDoEnvio = crypto.randomUUID();
    const rascunhoEnviado = readBookingDraft(shopSlug);
    if (rascunhoEnviado) {
      writeBookingDraft({ ...rascunhoEnviado, envio: idDoEnvio });
      guardarEscolhaDoEnvio(rascunhoEnviado);
    }
    // sem rascunho desta loja não há o que apagar depois (a chave é uma só)
    const enviado = rascunhoEnviado ? textoDoRascunho() : null;
    setEnviando(true);
    const soltar = () => {
      if (aindaOMaisNovo()) setEnviando(false);
    };
    // rede pendurada não pode prender a pessoa na tela
    const prazo = window.setTimeout(soltar, LIMITE_DO_VOLTAR_MS);
    return {
      terminar: () => {
        window.clearTimeout(prazo);
        soltar();
      },
      confirmadoForaDaTela: (pendente) => {
        // só o rascunho intacto deste envio: qualquer escolha depois dele fica
        if (enviado && textoDoRascunho() === enviado) clearBookingDraft();
        if (pendente) guardarPagamentoPendente(shopSlug, pendente);
      },
    };
  };

  async function escolherServico(s: Service, shopId: string) {
    const aindaVale = escolhaDeServico.iniciar();
    toast.dismiss(AVISO_DE_SERVICO);
    const adiantados =
      !adiantadosUsados.current &&
      !catalogoVencido.current &&
      tentativa === 0 &&
      Date.now() - montadaEm <= VALIDADE_DOS_ADIANTADOS_MS
        ? doServidor?.profissionais[s.id]
        : undefined;
    adiantadosUsados.current = true;
    const { data: eligible, error } = adiantados
      ? { data: adiantados, error: null }
      : // o cliente baixa sob demanda; se nem ele vier, é a mesma falha da consulta
        await carregarSupabase().then(
          (supabase) =>
            supabase.rpc(
              "list_public_booking_professionals" as never,
              { _shop_id: shopId, _service_id: s.id } as never,
            ),
          (erro: unknown) => ({
            data: null,
            error: erro instanceof Error ? erro : new Error(String(erro)),
          }),
        );
    // a pessoa já escolheu outro, voltou ou saiu: esta resposta não vale
    if (!aindaVale()) return;
    if (error) {
      toast.error("Não foi possível carregar os profissionais deste serviço.", {
        id: AVISO_DE_SERVICO,
        action: {
          label: "Tentar de novo",
          onClick: () => {
            // o aviso pode sobreviver à tela: só repete se a escolha ainda é a dele
            if (aindaVale()) void escolherServico(s, shopId);
          },
        },
      });
      return;
    }
    const elegiveis = (eligible ?? []) as unknown as Professional[];
    // G6, Parte C (b): um profissional só para este serviço não precisa de
    // escolha. Ele já fica escolhido e o cliente vai direto para a data.
    const unico = elegiveis.length === 1 ? elegiveis[0]! : null;
    const valor = servicoComValor(s, precos, unico?.id);
    setProfessionals(elegiveis);
    novoAgendamento();
    setService(s);
    setProfessional(unico);
    setDate(null);
    setSlot(null);
    writeBookingDraft({
      shopId,
      shopSlug,
      serviceId: s.id,
      serviceName: s.name,
      professionalId: unico?.id ?? null,
      professionalName: unico?.name ?? null,
      date: null,
      time: null,
      duration: valor.duration_minutes,
      price: valor.price,
    });
    setStep(unico ? 3 : 2);
    contarPassoDoAgendamento(shopId, "service_selected");
    // profissional único já fica escolhido: sem isto o funil perderia esse passo
    if (unico) contarPassoDoAgendamento(shopId, "professional_selected");
  }

  /*
   * Dias fechados que chegam DEPOIS (revalidação: incerto -> confirmado) não
   * refazem a carga, mas a escolha em curso não pode ficar num dia que passou a
   * estar fechado: descarta data e horário (também no rascunho) e volta à data.
   */
  useEffect(() => {
    if (!dataEmDiaFechado(date, diasFechados, datasAbertas)) return;
    setDate(null);
    setSlot(null);
    setStep((atual) => etapaSemData(atual));
    const rascunho = readBookingDraft(shopSlug);
    if (rascunho) writeBookingDraft({ ...rascunho, date: null, time: null });
  }, [diasFechados, datasAbertas, date, shopSlug]);

  /*
   * Virada do dia NO FUSO DA LOJA com o assistente aberto (ou rascunho antigo):
   * uma data escolhida que ficou no passado não pode seguir para os horários.
   * Mesmo tratamento do dia que passou a estar fechado (TEC-15, revisão Codex).
   */
  // relógio de minuto: só faz a página reavaliar (o "hoje" é calculado na hora)
  const [minuto, setMinuto] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setMinuto((m) => m + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const fusoDaLoja = shop ? fusoValido(shop.timezone) : null;
  /*
   * Na tela do profissional, já pede os horários do primeiro dia aberto de cada um;
   * na da data, os de quem foi escolhido (ver pedidosAdiantados).
   * Efeito: só roda no navegador, depois da hidratação; nada entra no HTML.
   */
  const [horariosAdiantados] = useState(() => criarHorariosAdiantados<RespostaDeHorarios>());
  // F27-6: a loja pode pedir o profissional antes do serviço. A equipe vem num
  // pedido só, apenas nessas lojas; sem ela (falha, ou um profissional só) a
  // ordem é a de sempre, para ninguém ficar sem conseguir agendar.
  const pedeProfissionalPrimeiro = shop?.booking_start_with_professional === true;
  const [equipeLida, setEquipeLida] = useState<{
    loja: string;
    equipe: MembroDaEquipe[] | null;
  } | null>(null);
  const lojaComEquipe = pedeProfissionalPrimeiro ? (shop?.id ?? null) : null;
  useEffect(() => {
    if (!lojaComEquipe) return;
    let cancelado = false;
    void carregarEquipe(lojaComEquipe).then((equipe) => {
      if (cancelado) return;
      setEquipeLida({ loja: lojaComEquipe, equipe });
      // recarregou depois de escolher a pessoa e antes do serviço: volta ao serviço
      const rascunho = readBookingDraft(shopSlug);
      if (!equipe || !rascunho || rascunho.shopId !== lojaComEquipe || rascunho.serviceId) return;
      const quem = equipe.find((m) => m.id === rascunho.professionalId) ?? null;
      if (rascunho.professionalId && !quem) {
        clearBookingDraft();
        return;
      }
      setProfessional(quem);
      setSemPreferencia(quem === null);
      setStep(2);
    });
    return () => {
      cancelado = true;
    };
  }, [lojaComEquipe, shopSlug]);
  const equipeDaLoja = equipeLida && equipeLida.loja === lojaComEquipe ? equipeLida : null;
  const profissionalPrimeiro = pedeProfissionalPrimeiro && equipeDaLoja?.equipe !== null;
  // um só profissional faz o serviço: a etapa 2 não existe (contagem e "Voltar")
  const etapaDoProfissionalPulada = !profissionalPrimeiro && professionals.length === 1;
  const equipe = equipeDaLoja?.equipe ?? null;
  const buscarHorarios = useServerFn(getPublicAvailability);
  useEffect(() => {
    const tela =
      step === 2 && !profissionalPrimeiro ? "profissional" : step === 3 && !date ? "data" : null;
    if (!tela || !service || !fusoDaLoja) return;
    const pedidos = pedidosAdiantados({
      tela,
      service,
      professional,
      professionals,
      fuso: fusoDaLoja,
      diasFechados,
      datasAbertas,
    });
    for (const pedido of pedidos) {
      horariosAdiantados.adiantar(pedido, () => buscarHorarios({ data: pedido }));
    }
  }, [
    step,
    date,
    service,
    professional,
    professionals,
    fusoDaLoja,
    diasFechados,
    datasAbertas,
    buscarHorarios,
    horariosAdiantados,
    profissionalPrimeiro,
  ]);
  useEffect(() => {
    // sem a loja carregada não há fuso confiável: nada é invalidado antes disso
    if (!date || !fusoDaLoja) return;
    const hojeDaLoja = format(hojeNoFuso(fusoDaLoja), "yyyy-MM-dd");
    if (!diaJaPassou(date, hojeDaLoja)) return;
    setDate(null);
    setSlot(null);
    setStep((atual) => (atual > 3 ? 3 : atual));
    const rascunho = readBookingDraft(shopSlug);
    if (rascunho) writeBookingDraft({ ...rascunho, date: null, time: null });
  }, [minuto, fusoDaLoja, date, shopSlug]);

  /*
   * "Hoje"/"Amanhã"/"Escolher dia" da busca levam o dia em ?data=AAAA-MM-DD. Quando a pessoa
   * CHEGA à etapa de data sem dia escolhido, o dia da URL já vem marcado (e os horários dele
   * aparecem logo abaixo, como em qualquer dia tocado). Não pula etapa, não escolhe horário e
   * vale uma vez por abertura. O rascunho vence: com dia já escolhido (restaurado) nada muda, para
   * nunca descartar o que a pessoa já fez. Dia inválido, passado, fora da faixa oferecida ou em
   * que a loja não abre é ignorado em silêncio.
   */
  const dataDoLinkUsada = useRef(false);
  useEffect(() => {
    if (dataDoLinkUsada.current || step !== 3 || !service || !shop || !fusoDaLoja) return;
    // a primeira chegada à etapa de data gasta o ?data=, com ou sem dia já escolhido: depois de
    // "Trocar data" ele não volta a mandar na tela
    dataDoLinkUsada.current = true;
    if (date) return;
    const hojeDaLoja = format(hojeNoFuso(fusoDaLoja), "yyyy-MM-dd");
    const dia = lerDiaDoLink(window.location.search, hojeDaLoja);
    if (!dia) return;
    const d = diasOferecidos(hojeDaLoja).find((x) => format(x, "yyyy-MM-dd") === dia);
    if (!d || lojaNaoAbre(d, diasFechadosRef.current, datasAbertasRef.current)) return;
    setDate(d);
    setSlot(null);
    writeBookingDraft({
      shopId: shop.id,
      shopSlug,
      serviceId: service.id,
      serviceName: service.name,
      professionalId: professional?.id ?? null,
      professionalName: professional?.name ?? null,
      semPreferencia,
      date: dia,
      time: null,
      duration: service.duration_minutes,
      price: service.price,
    });
  }, [step, service, date, shop, fusoDaLoja, professional, semPreferencia, shopSlug]);

  // logada ao chegar, ou acabou de entrar: o rascunho pronto vai para a confirmação.
  // Sem o fuso da loja (ainda carregando) não promove: a assinatura é refeita quando
  // ele chega, já com o dia do horário no calendário da loja (TEC-15)
  const promoverRascunho = useCallback(() => {
    const draft = readBookingDraft(shopSlug);
    if (draft && rascunhoProntoParaConfirmar(draft, diasFechados, fusoDaLoja, datasAbertas)) {
      setPedeConfirmacao(true);
    }
  }, [shopSlug, diasFechados, datasAbertas, fusoDaLoja]);
  const { authResolved, authedUser } = useSessaoDoAgendar(promoverRascunho);

  // Atende ao pedido do login com o estado ATUAL (ver decidirPedidoDeConfirmacao):
  // enquanto a loja carrega o pedido fica guardado; depois, ou volta à
  // confirmação com a escolha montada, ou cai (R21 a).
  useEffect(() => {
    if (!pedeConfirmacao) return;
    const decisao = decidirPedidoDeConfirmacao({
      carregandoLoja: shopLoading,
      slot,
      temProfissional: !!professional,
      duracaoDoServicoMin: service?.duration_minutes ?? null,
    });
    if (decisao === "manter") return;
    setPedeConfirmacao(false);
    if (decisao === "atender") setStep(6);
  }, [pedeConfirmacao, shopLoading, slot, professional, service]);

  useEffect(() => {
    let cancelled = false;
    /*
     * Falha passageira (rede, servidor fora, timeout) NÃO é "empresa não atende":
     * dizer isso fazia o cliente desistir de uma loja que funciona. Toda falha de
     * leitura vira o estado "falha", com "Tentar de novo"; só a ausência confirmada
     * da loja na vitrine, ou a prontidão negada, vira "indisponível".
     */
    // cada tentativa tem as próprias requisições; falha, nova tentativa ou saída as abortam
    const abortar = new AbortController();
    let limite: ReturnType<typeof setTimeout> | undefined;
    const falhou = (mensagem: string) => {
      if (cancelled) return;
      cancelled = true; // depois da falha, nada que chegue atrasado mexe na tela
      clearTimeout(limite);
      abortar.abort();
      setShopError({ tipo: "falha", mensagem });
      setShopLoading(false);
    };
    /*
     * Requisição que nunca responde (rede pendurada) não pode deixar a tela
     * carregando para sempre. O limite vale POR ETAPA (é reiniciado antes de cada
     * leitura), não para a cadeia inteira: conexão lenta mas viva não vira falha.
     */
    const vigiar = () => {
      clearTimeout(limite);
      limite = setTimeout(
        () => falhou("A empresa demorou para responder. Verifique a conexão e tente de novo."),
        20_000,
      );
    };
    if (doServidor && doServidor.shop.slug !== shopSlug) catalogoVencido.current = true;
    const pronto = tentativa === 0 && !catalogoVencido.current ? doServidor : null;
    const lerDaRede = async (): Promise<{
      shopRow: Shop;
      serviceRows: Service[];
      precosDaLoja: PrecoPublico[];
    } | null> => {
      vigiar();
      const supabase = await carregarSupabase().catch(() => null);
      if (cancelled) return null;
      if (!supabase) {
        falhou(
          "Não foi possível carregar esta empresa agora. Verifique a conexão e tente de novo.",
        );
        return null;
      }
      const { data: s, error } = await supabase
        .from("marketplace_shops" as never)
        .select("*")
        .eq("slug", shopSlug)
        .in("business_type", [...CURRENT_VERTICAL.businessTypes])
        .abortSignal(abortar.signal)
        .maybeSingle();
      if (cancelled) return null;
      if (error) {
        falhou(
          "Não foi possível carregar esta empresa agora. Verifique a conexão e tente de novo.",
        );
        return null;
      }
      if (!s) {
        let perfil = perfilPublicoRef.current;
        /*
         * Perfil do loader não lido (falha ou tempo esgotado): relê aqui, com o
         * mesmo vigia, em vez de depender de quando o router publica o loader
         * refeito. Sem ele não dá para oferecer o contato da empresa, então se
         * falhar de novo é falha passageira, com "Tentar de novo".
         */
        if (perfil.incerto) {
          vigiar();
          let relido: Awaited<ReturnType<typeof getBarberCatalogProfile>> | undefined;
          try {
            relido = await getBarberCatalogProfile({
              data: { slug: shopSlug },
              signal: abortar.signal,
            });
          } catch {
            relido = undefined;
          }
          if (cancelled) return null;
          if (relido === undefined) {
            falhou(
              "Não foi possível confirmar os dados desta empresa agora. Verifique a conexão e tente de novo.",
            );
            return null;
          }
          perfil = {
            nome: relido?.name ?? null,
            telefone: relido?.phone ?? null,
            incerto: false,
          };
        }
        const contato = perfil.nome
          ? contatosDaLoja({ name: perfil.nome, phone: perfil.telefone })
          : null;
        /*
         * NÃO dizer "Barbearia não encontrada" aqui.
         *
         * Esta consulta lê `marketplace_shops`, que é uma PROJEÇÃO PÚBLICA
         * filtrada por prontidão. Uma barbearia que existe, está configurada e
         * tem dono — mas ainda não tem serviço público vinculado a profissional
         * ativo (o `no_bookable_service_professional` de
         * `shop_ready_for_bookings`) — não aparece nesta projeção.
         *
         * Medido em produção (GOAL-NEXT-01 · REQ-N05): três barbearias reais
         * caíram nesta linha e a página dizia "Barbearia não encontrada." para
         * lojas que existem. O dono tentava abrir o próprio link público e
         * concluía que o sistema havia perdido a loja.
         *
         * A mensagem abaixo é a MESMA que o caminho de prontidão usa logo
         * adiante: as duas condições são idênticas do ponto de vista de quem
         * tenta agendar. E ela dá uma saída (falar com o estabelecimento).
         */
        setShopError({
          tipo: "indisponivel",
          mensagem:
            "O agendamento online está indisponível no momento. Fale direto com o estabelecimento.",
          ...(contato
            ? { contato: { whatsapp: contato.whatsapp, telefone: contato.telefone } }
            : {}),
        });
        setShopLoading(false);
        return null;
      }
      const shopRow = s as unknown as Shop;
      setShop(shopRow);

      /*
       * PRONTIDÃO REAL antes de oferecer o fluxo. Estar visível no marketplace não
       * é o mesmo que estar pronta para atender: `bookings_enabled` nasce `true` por
       * DEFAULT no banco, e havia barbearia publicada sem UM serviço e sem UM
       * profissional. O servidor já recusa (book_appointment_guest devolve
       * 'shop_not_ready_for_booking'), mas deixar a pessoa preencher o formulário
       * inteiro para só então falhar é desonesto — a recusa vem aqui, na entrada.
       */
      vigiar();
      const { data: pronta, error: readinessError } = await supabase
        .rpc(
          "dz23_shop_ready_for_booking" as never,
          {
            _shop_id: shopRow.id,
          } as never,
        )
        .abortSignal(abortar.signal);
      if (cancelled) return null;
      if (readinessError) {
        falhou("Não foi possível confirmar a agenda desta empresa agora. Tente de novo.");
        return null;
      }
      if (pronta !== true) {
        // só os campos do contato; contatosDaLoja normaliza o número e monta wa.me/tel:
        const contato = contatosDaLoja({
          name: shopRow.name,
          phone: perfilPublicoRef.current.telefone,
        });
        setShopError({
          tipo: "indisponivel",
          mensagem:
            "O agendamento online está indisponível no momento. Fale direto com o estabelecimento.",
          contato: { whatsapp: contato.whatsapp, telefone: contato.telefone },
        });
        setShopLoading(false);
        return null;
      }

      vigiar();
      const [{ data: srv, error: servicesError }, precosDaLoja] = await Promise.all([
        supabase
          .from("public_services" as never)
          .select("*")
          .eq("shop_id", shopRow.id)
          .eq("active", true)
          .order("name")
          .abortSignal(abortar.signal),
        lerPrecosPublicos(supabase, shopRow.id, abortar.signal).catch(() => null),
      ]);
      if (cancelled) return null;
      if (servicesError || !precosDaLoja) {
        falhou("Não foi possível carregar os serviços desta empresa agora. Tente de novo.");
        return null;
      }
      const serviceRows = (srv ?? []) as unknown as Service[];
      setServices(serviceRows);
      setPrecos(precosDaLoja);
      return { shopRow, serviceRows, precosDaLoja };
    };
    (async () => {
      const guardado = readBookingDraft(shopSlug);
      // A URL vence o rascunho antigo do aparelho (menos ao recarregar a página)
      const leOLink = !linkAplicado.current && !(guardado && paginaRevisitada());
      const doLink = leOLink ? lerEscolhaDoLink(window.location.search) : null;
      // convite de retorno (3484): o código vira o serviço só aqui; sem resposta, começa do zero
      const doRetorno = leOLink && !doLink ? lerRetornoDoLink(window.location.search) : null;
      // Primeira visita com o HTML pronto: nada de spinner. Com rascunho, a etapa 1
      // fica desligada até ele ser aplicado, para um toque não ser desfeito.
      setShopLoading(!pronto);
      setRestaurando(!!pronto && !!(doLink || doRetorno || guardado?.serviceId));
      setShopError(null);
      const lido = pronto
        ? { shopRow: pronto.shop, serviceRows: pronto.services, precosDaLoja: pronto.precos }
        : await lerDaRede();
      if (!lido) return;
      const { shopRow, serviceRows, precosDaLoja } = lido;

      let idNoLink = doLink?.profissional ? doLink.servico : null;
      if (doRetorno) {
        idNoLink = await Promise.race([
          abrirRetorno({ data: { slug: shopSlug, codigo: doRetorno } }).catch(() => null),
          new Promise<null>((ok) => setTimeout(() => ok(null), LIMITE_DO_RETORNO_MS)),
        ]);
        if (cancelled) return;
      }
      // pedido pela metade não consulta nada: começa do zero
      const servicoDoLink = idNoLink ? serviceRows.find((item) => item.id === idNoLink) : undefined;
      const peloEndereco = doLink !== null || doRetorno !== null;
      const idDoServico = peloEndereco ? servicoDoLink?.id : guardado?.serviceId;
      // o link usa os profissionais que já vieram no HTML: nenhuma consulta a mais
      const prontos = servicoDoLink ? pronto?.profissionais[servicoDoLink.id] : undefined;
      let professionalRows: Professional[] = prontos ?? [];
      if (idDoServico && !prontos) {
        adiantadosUsados.current = true; // a leitura abaixo é mais nova que o HTML
        vigiar();
        const supabase = await carregarSupabase().catch(() => null);
        if (cancelled) return;
        // sem o cliente, é a mesma falha da consulta (que pelo link não é erro da tela)
        const { data: eligible, error: professionalsError } = supabase
          ? await supabase
              .rpc(
                "list_public_booking_professionals" as never,
                { _shop_id: shopRow.id, _service_id: idDoServico } as never,
              )
              .abortSignal(abortar.signal)
          : { data: null, error: new Error("cliente do Supabase não carregou") };
        if (cancelled) return;
        // pelo link, a falha não é erro da tela: começa do zero
        if (professionalsError && !peloEndereco) {
          falhou("Não foi possível carregar os profissionais desta empresa agora. Tente de novo.");
          return;
        }
        professionalRows = (eligible ?? []) as unknown as Professional[];
      }
      let draft = guardado;
      if (peloEndereco) {
        // só preenche com serviço e profissional que a loja oferece hoje; senão,
        // começa do zero sem aviso
        linkAplicado.current = true;
        // o convite não escolhe a pessoa: fica escolhida só quando uma única faz o serviço
        const quem = doLink
          ? professionalRows.find((item) => item.id === doLink.profissional)
          : professionalRows.length === 1
            ? professionalRows[0]
            : undefined;
        const valor = servicoDoLink && servicoComValor(servicoDoLink, precosDaLoja, quem?.id);
        draft =
          servicoDoLink && valor && (quem || (doRetorno && professionalRows.length > 1))
            ? {
                shopId: shopRow.id,
                shopSlug,
                serviceId: servicoDoLink.id,
                serviceName: servicoDoLink.name,
                professionalId: quem?.id ?? null,
                professionalName: quem?.name ?? null,
                semPreferencia: !quem && shopRow.booking_start_with_professional === true,
                date: null,
                time: null,
                duration: valor.duration_minutes,
                price: valor.price,
              }
            : null;
        if (draft) writeBookingDraft(draft);
        else clearBookingDraft();
      }
      // profissional primeiro: a pessoa guardada já não faz este serviço, recomeça por ela
      if (
        shopRow.booking_start_with_professional &&
        draft?.serviceId &&
        draft.professionalId &&
        !professionalRows.some((item) => item.id === draft?.professionalId)
      ) {
        clearBookingDraft();
        draft = null;
      }
      setProfessionals(draft ? professionalRows : []);

      // sem serviço (a loja pede o profissional primeiro) quem retoma é a leitura da equipe
      if (draft && draft.serviceId && draft.shopId === shopRow.id) {
        const draftService = draft.serviceId
          ? (serviceRows.find((item) => item.id === draft.serviceId) ?? null)
          : null;
        const draftProfessional = draft.professionalId
          ? (professionalRows.find((item) => item.id === draft.professionalId) ?? null)
          : null;
        setService(draftService);
        setProfessional(draftProfessional);
        // F16: a escolha "sem preferência" sobrevive ao recarregar a página
        setSemPreferencia(draft.semPreferencia === true || draft.professionalId === null);
        // Rascunho numa data que a loja passou a fechar: descarta data e horário
        // e volta para a escolha de data (que já mostra o dia como fechado).
        // Com horário, o dia vem do INSTANTE no fuso da loja (TEC-15): um
        // rascunho antigo, gravado com o dia do navegador, volta no dia certo.
        const fusoDoRascunho = fusoValido(shopRow.timezone);
        const draftDate = dataEfetivaDoRascunho(draft, fusoDoRascunho);
        if (
          rascunhoComDataRuim(
            draft,
            diasFechadosRef.current,
            fusoDoRascunho,
            datasAbertasRef.current,
          )
        ) {
          // Persiste o rascunho sem data/horário: nenhum outro caminho (ex.: o
          // efeito de login) volta a promover a etapa 6 com o dia fechado.
          writeBookingDraft({ ...draft, date: null, time: null });
          setDate(null);
          setSlot(null);
          setStep(draftProfessional || draft.professionalId === null ? 3 : 2);
          setShopLoading(false);
          return;
        }
        setDate(draftDate);
        // O horário só volta montado: instante completo e válido E a duração do
        // rascunho igual à do serviço HOJE (o servidor recusa outro fim). Sem
        // isso (lixo, formato antigo, duração corrompida, serviço que mudou de
        // duração) ele sai do rascunho, o dia fica, e a pessoa escolhe de novo.
        const instante = instanteDoRascunho(draft.time);
        const duracao = duracaoDoRascunho(draft.duration);
        const duracaoConfere =
          !!duracao &&
          !!draftService &&
          duracao ===
            servicoComValor(draftService, precosDaLoja, draft.professionalId).duration_minutes;
        const slotDoRascunho: Slot | null =
          instante && duracao && duracaoConfere && draft.time
            ? {
                start: instante,
                end: new Date(instante.getTime() + duracao * 60_000),
                iso: draft.time,
                // hora no fuso da loja, como o servidor rotula (TEC-15)
                label: formatTimeLocal(instante, fusoDoRascunho),
              }
            : null;
        const horario = slotDoRascunho ? slotDoRascunho.iso : null;
        // o rascunho passa a guardar o dia certo (o do instante, no fuso da loja)
        const diaCerto = draftDate ? format(draftDate, "yyyy-MM-dd") : null;
        if (diaCerto !== draft.date || horario !== draft.time) {
          writeBookingDraft({ ...draft, date: diaCerto, time: horario });
        }
        if (slotDoRascunho) setSlot(slotDoRascunho);

        // a mesma regra dos caminhos de login (fuso, horário montado, dia aberto)
        if (
          slotDoRascunho &&
          draftProfessional &&
          rascunhoProntoParaConfirmar(
            draft,
            diasFechadosRef.current,
            fusoDoRascunho,
            datasAbertasRef.current,
          )
        ) {
          setStep(6);
        } else if (draftDate) setStep(3);
        // profissional primeiro: o serviço é o último passo antes da data, com
        // ou sem preferência de profissional
        else if (draft.professionalId) setStep(3);
        else if (
          draft.serviceId &&
          draft.semPreferencia === true &&
          shopRow.booking_start_with_professional
        )
          setStep(3);
        else if (draft.serviceId) setStep(2);
      }
      setShopLoading(false);
    })()
      .catch((e: unknown) => {
        // abort de nova tentativa, troca de loja ou saída da tela é esperado, não é falha
        if (cancelled) return;
        logger.error("[agendar] falha ao carregar a empresa", e);
        falhou(
          "Não foi possível carregar esta empresa agora. Verifique a conexão e tente de novo.",
        );
      })
      .finally(() => {
        clearTimeout(limite);
        if (!cancelled) setRestaurando(false);
      });
    return () => {
      cancelled = true;
      clearTimeout(limite);
      abortar.abort();
    };
  }, [shopSlug, tentativa, doServidor]);

  /*
   * Vitrine isolada (G1) também enquanto carrega e quando falha: o rodapé mínimo
   * sempre, e a identidade da loja quando o perfil público (loader) já trouxe o
   * nome. Sem o nome, nenhum cabeçalho: nada de cabeçalho global no lugar.
   */
  const contatoDoPerfil = nomePublico
    ? contatosDaLoja({ name: nomePublico, phone: telefonePublico })
    : null;
  const identidadeDoPerfil =
    nomePublico && contatoDoPerfil
      ? {
          nome: nomePublico,
          href: `/${shopSlug}`,
          logoUrl: dadosRota?.imagem ?? null,
          whatsapp: contatoDoPerfil.whatsapp,
          telefone: contatoDoPerfil.telefone,
        }
      : null;

  if (shopLoading) {
    return (
      <div className="min-h-screen flex flex-col bg-background">
        {identidadeDoPerfil ? <VitrineCabecalho loja={identidadeDoPerfil} /> : null}
        <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-6" aria-busy="true">
          <EsqueletoDeCartoes rotulo="Carregando o agendamento" />
        </main>
        <VitrineRodape />
      </div>
    );
  }

  if (shopError || !shop) {
    const falhaPassageira = shopError?.tipo !== "indisponivel";
    return (
      <div className="min-h-screen flex flex-col bg-background">
        {identidadeDoPerfil ? <VitrineCabecalho loja={identidadeDoPerfil} /> : null}
        <main className="flex flex-1 items-center justify-center px-4 py-8">
          <Card className="p-8 text-center max-w-md">
            <h1 className="text-xl font-semibold">
              {falhaPassageira ? "Não deu para carregar o agendamento" : "Agendamento indisponível"}
            </h1>
            <p
              className="text-sm text-muted-foreground mt-2"
              role={falhaPassageira ? "alert" : undefined}
            >
              {shopError?.mensagem ??
                "Não foi possível carregar esta empresa agora. Tente de novo."}
            </p>
            {falhaPassageira ? (
              <Button
                type="button"
                className="mt-4"
                disabled={tentando}
                onClick={() => void tentarDeNovo()}
              >
                {tentando ? "Tentando…" : "Tentar de novo"}
              </Button>
            ) : shopError?.contato?.whatsapp || shopError?.contato?.telefone ? (
              // a saída é o contato da própria empresa, não a home do Brizu
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {shopError.contato.whatsapp && (
                  <Button asChild>
                    <a href={shopError.contato.whatsapp} target="_blank" rel="noopener noreferrer">
                      Falar no WhatsApp da empresa
                    </a>
                  </Button>
                )}
                {shopError.contato.telefone && (
                  <Button asChild variant="outline">
                    <a href={shopError.contato.telefone}>Ligar para a empresa</a>
                  </Button>
                )}
              </div>
            ) : (
              // sem contato: só a página da própria empresa (vitrine isolada, G1:
              // nada de mandar o cliente procurar outra loja)
              <div className="mt-4 flex flex-wrap justify-center gap-x-6">
                <Link
                  to="/$slug"
                  params={{ slug: shopSlug }}
                  className="inline-flex min-h-11 items-center text-primary hover:underline"
                >
                  Ver a página da empresa
                </Link>
              </div>
            )}
          </Card>
        </main>
        <VitrineRodape />
      </div>
    );
  }

  // vitrine isolada (G1): a identidade desta loja em todas as etapas, inclusive a confirmação
  const contatoDaLoja = contatosDaLoja({ name: shop.name, phone: telefonePublico });
  const identidade = {
    nome: shop.name,
    href: `/${shop.slug}`,
    // foto pública já assinada pelo loader (shops.logo_url é caminho do storage, não URL)
    logoUrl: dadosRota?.imagem ?? null,
    whatsapp: contatoDaLoja.whatsapp,
    telefone: contatoDaLoja.telefone,
  };

  // dia escolhido (na lista de dias ou em "Ver o próximo dia com horário")
  const escolherData = (d: Date) => {
    if (!service) return;
    contarPassoDoAgendamento(shop.id, "date_selected");
    fixarData(d);
  };
  // grava o dia no estado e no rascunho; a contagem do funil é só do toque da pessoa
  const fixarData = (d: Date) => {
    if (!service) return;
    setHorarioOcupado(false);
    setDate(d);
    setSlot(null);
    writeBookingDraft({
      shopId: shop.id,
      shopSlug,
      serviceId: service.id,
      serviceName: service.name,
      professionalId: professional?.id ?? null,
      professionalName: professional?.name ?? null,
      semPreferencia,
      date: format(d, "yyyy-MM-dd"),
      time: null,
      duration: service.duration_minutes,
      price: service.price,
    });
  };

  // profissional primeiro: nada é pedido à rede, a equipe já traz os serviços de cada um
  const escolherProfissionalAntes = (p: Professional | null) => {
    novoAgendamento();
    setProfessional(p);
    setSemPreferencia(p === null);
    setService(null);
    setDate(null);
    setSlot(null);
    writeBookingDraft({
      shopId: shop.id,
      shopSlug,
      serviceId: null,
      serviceName: null,
      professionalId: p?.id ?? null,
      professionalName: p?.name ?? "Sem preferência",
      semPreferencia: p === null,
      date: null,
      time: null,
      duration: null,
      price: null,
    });
    setStep(2);
    contarPassoDoAgendamento(shop.id, "professional_selected");
  };
  const escolherServicoDepois = (s: Service) => {
    setProfessionals(quemFaz(equipe ?? [], s.id));
    novoAgendamento();
    // "sem preferência": o profissional que um horário anterior fixou não vale aqui
    const quem = semPreferencia ? null : professional;
    const valor = servicoComValor(s, precos, quem?.id);
    setProfessional(quem);
    setService(s);
    setDate(null);
    setSlot(null);
    writeBookingDraft({
      shopId: shop.id,
      shopSlug,
      serviceId: s.id,
      serviceName: s.name,
      professionalId: quem?.id ?? null,
      professionalName: quem?.name ?? "Sem preferência",
      semPreferencia,
      date: null,
      time: null,
      duration: valor.duration_minutes,
      price: valor.price,
    });
    setStep(3);
    contarPassoDoAgendamento(shop.id, "service_selected");
  };

  // "Trocar" do resumo: solta o horário e volta ao passo do campo
  const trocar = (campo: CampoDoResumo) => () => {
    const plano = planoDaTroca(campo, { semPreferencia, profissionalPrimeiro });
    escolhaDeServico.invalidar();
    setHorarioOcupado(false);
    setSlot(null);
    if (plano.limparData) setDate(null);
    if (plano.limparProfissional) setProfessional(null);
    esquecerHorarioDoRascunho(shopSlug, { tambemData: plano.limparData });
    if (plano.limparProfissional) {
      // o rascunho também solta o profissional que o horário tinha fixado
      const rascunho = readBookingDraft(shopSlug);
      if (rascunho) writeBookingDraft(rascunhoAposHorarioOcupado(rascunho, true));
    }
    if (profissionalPrimeiro) {
      // o serviço depende de quem atende: trocar a pessoa recomeça o serviço
      if (campo === "profissional") {
        setService(null);
        setProfessional(null);
        // senão um recarregar aqui traria de volta a escolha que a pessoa desfez
        clearBookingDraft();
      }
      // "sem preferência": o profissional que o horário fixou não filtra os serviços
      if (campo === "servico" && semPreferencia) setProfessional(null);
    }
    setStep(plano.etapa);
  };
  const trocas = Object.fromEntries(
    camposTrocaveis({
      step,
      temData: date !== null,
      temHorario: slot !== null,
      quantosProfissionais: profissionalPrimeiro ? (equipe?.length ?? 0) : professionals.length,
      profissionalPrimeiro,
    }).map((campo) => [campo, trocar(campo)]),
  );

  if (confirmation) {
    return (
      <div className="min-h-screen bg-background flex flex-col">
        <VitrineCabecalho loja={identidade} />
        <ConfirmationScreen
          shopName={shop.name}
          {...confirmation}
          local={enderecoEscrito(shop)}
          fuso={fusoValido(shop.timezone)}
          voltarAoWhatsApp={veioDeLa ? (contatoDaLoja.whatsapp?.split("?")[0] ?? null) : null}
          onNewBooking={() => {
            setNovoDepoisDaReserva(true);
            setConfirmation(null);
            setService(null);
            setProfessional(null);
            setDate(null);
            setSlot(null);
            clearBookingDraft();
            setStep(1);
          }}
        />
        <VitrineRodape />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {/* vitrine isolada (G1): só a identidade desta loja, sem navegação do diretório */}
      <VitrineCabecalho loja={identidade} />
      <div id="main-content" className="sr-only">
        Conteúdo principal de agendamento
      </div>
      {/* <div>, não <header>: o cabeçalho da loja já é o `banner` da página.
          Dois banners na árvore de acessibilidade quebram a navegação por
          landmarks — medido, esta rota tinha banner=2. */}
      <div className="border-b border-border bg-background">
        <div className="mx-auto max-w-2xl px-4 py-3 flex items-center gap-3">
          <Scissors className="h-5 w-5 text-primary" aria-hidden="true" />
          {/* data e horário são uma tela só (G6, Parte C c): 4 passos para o cliente */}
          <div className="flex-1 text-sm text-muted-foreground">
            {/* no passo do serviço ainda não se sabe quantos o fazem */}
            {textoDoPasso(step, step > 1 && etapaDoProfissionalPulada)}
            <BarraDePassos
              atual={passoVisivel(step, step > 1 && etapaDoProfissionalPulada)}
              total={totalDePassos(step > 1 && etapaDoProfissionalPulada)}
            />
          </div>
        </div>
      </div>

      {/* scroll-mt: o resumo fixo não cobre quem recebe o foco (WCAG 2.4.11) */}
      <main
        ref={areaDaEtapa}
        className="mx-auto max-w-2xl px-4 py-6 flex-1 w-full [&_:is(a,button,input,select,textarea)]:scroll-mt-48"
      >
        <AvisoAoCliente slug={shopSlug} />
        {/* o "Voltar" vem antes do resumo: assim o resumo fica junto do título da etapa, em vez
            de um botão solto entre os dois */}
        {step > 1 && (
          <Button
            variant="ghost"
            size="sm"
            className="mb-3"
            disabled={enviando}
            onClick={() => {
              escolhaDeServico.invalidar();
              if (step === 6) {
                // o horário escolhido é descartado: um reload não pode ressuscitá-lo
                setSlot(null);
                esquecerHorarioDoRascunho(shopSlug);
              }
              // com um profissional só, a etapa 2 foi pulada: voltar da data é voltar ao serviço
              setStep((s) =>
                s === 3 && etapaDoProfissionalPulada
                  ? 1
                  : s === 6
                    ? 3 // dos dados volta para a tela de data e horário
                    : ((s - 1) as Step),
              );
            }}
          >
            <ChevronLeft className="h-4 w-4 mr-1" /> Voltar
          </Button>
        )}
        <BookingProgress
          step={step}
          service={service}
          professional={professional}
          date={date}
          slot={slot}
          fuso={fusoValido(shop.timezone)}
          trocas={trocas}
          bloqueado={enviando}
          profissionalPrimeiro={profissionalPrimeiro}
        />

        <p role="status" className="sr-only">
          {step === 3 && date
            ? `Horários de ${format(date, "d/MM")} logo abaixo dos dias, neste passo.`
            : ""}
        </p>

        {pagamentoPendente && (
          <div
            role="status"
            className="mb-3 rounded-md border border-status-aviso/30 bg-status-aviso-bg p-3 text-status-aviso-fg"
          >
            <p className="text-sm font-medium">{pagamentoPendente.texto}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => window.location.assign(pagamentoPendente.url)}>
                Pagar agora
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  esquecerPagamentoPendente(shopSlug);
                }}
              >
                Dispensar
              </Button>
            </div>
          </div>
        )}

        {profissionalPrimeiro && step <= 2 && !equipe && (
          <EsqueletoDeCartoes rotulo="Carregando a equipe" comFoto />
        )}
        {profissionalPrimeiro && equipe && step === 1 && (
          <StepProfessional
            shopId={shop.id}
            professionals={equipe}
            onPick={escolherProfissionalAntes}
          />
        )}
        {profissionalPrimeiro && equipe && step === 2 && (
          <StepService
            services={servicosDaEquipe(
              services,
              equipe,
              semPreferencia ? null : (professional?.id ?? null),
            )}
            ocupado={restaurando}
            precos={precos}
            professionalId={semPreferencia ? null : professional?.id}
            onPick={escolherServicoDepois}
          />
        )}
        {!profissionalPrimeiro && step === 1 && (
          <StepService
            services={services}
            precos={precos}
            ocupado={restaurando}
            onPick={(s) => void escolherServico(s, shop.id)}
          />
        )}
        {!profissionalPrimeiro && step === 2 && service && (
          <StepProfessional
            shopId={shop.id}
            professionals={professionals}
            service={service}
            precos={precos}
            onPick={(p) => {
              const valor = servicoComValor(servicoEscolhido ?? service, precos, p?.id);
              novoAgendamento();
              setProfessional(p);
              setSemPreferencia(p === null);
              contarPassoDoAgendamento(shop.id, "professional_selected");
              setDate(null);
              setSlot(null);
              writeBookingDraft({
                shopId: shop.id,
                shopSlug,
                serviceId: service.id,
                serviceName: service.name,
                professionalId: p?.id ?? null,
                professionalName: p?.name ?? "Sem preferência",
                semPreferencia: p === null,
                date: null,
                time: null,
                duration: valor.duration_minutes,
                price: valor.price,
              });
              setStep(3);
            }}
          />
        )}
        {step === 3 && service && (
          <StepDate
            date={date}
            tz={fusoValido(shop.timezone)}
            diasFechados={diasFechados}
            datasAbertas={datasAbertas}
            diasFechadosIncertos={dadosRota?.diasFechadosIncertos === true}
            onPick={escolherData}
          />
        )}
        {/* G6, Parte C (c): os horários do dia escolhido aparecem logo abaixo dos dias */}
        {step === 3 && service && date && (
          <StepTime
            service={service}
            professional={professional}
            professionals={professionals}
            date={date}
            horarioOcupado={horarioOcupado}
            adiantados={horariosAdiantados}
            // a etapa de dados (com a validação) desce depois dos horários, sem disputar a banda
            onHorariosNaTela={adiantarPassoDeDadosQuandoOcioso}
            tz={fusoValido(shop.timezone)}
            diasFechados={diasFechados}
            datasAbertas={datasAbertas}
            onOutraData={escolherData}
            avisoDeVaga={
              <AvisoDeVaga
                slug={shopSlug}
                pedido={{
                  shopId: shop.id,
                  dia: format(date, "yyyy-MM-dd"),
                  servicoId: service.id,
                  profissionalId: professional?.id ?? null,
                }}
              />
            }
            onTrocarData={() => {
              setHorarioOcupado(false);
              setDate(null);
              setSlot(null);
              esquecerHorarioDoRascunho(shopSlug, { tambemData: true });
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            onPick={(s, p) => {
              setHorarioOcupado(false);
              setSlot(s);
              contarPassoDoAgendamento(shop.id, "time_selected");
              if (p) setProfessional(p);
              const valor = servicoComValor(
                servicoEscolhido ?? service,
                precos,
                p?.id ?? professional?.id,
              );
              writeBookingDraft({
                shopId: shop.id,
                shopSlug,
                serviceId: service.id,
                serviceName: service.name,
                professionalId: p?.id ?? professional?.id ?? null,
                professionalName: p?.name ?? professional?.name ?? null,
                // o horário fixa um profissional; a escolha original fica guardada
                semPreferencia,
                date: format(date, "yyyy-MM-dd"),
                time: s.iso,
                duration: valor.duration_minutes,
                price: valor.price,
              });
              setStep(6);
            }}
          />
        )}
        {/* sem a sessão lida o envio sairia como visitante e sem o e-mail da conta */}
        {step === 6 && service && slot && !authResolved && (
          <div role="status" className="flex justify-center p-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
            <span className="sr-only">Conferindo sua conta</span>
          </div>
        )}
        {step === 6 && service && slot && authResolved && (
          <PassoDeDadosSobDemanda
            shop={shop}
            service={service}
            professional={professional!}
            slot={slot}
            authedUser={authedUser}
            dadosIniciais={
              dadosDigitados ??
              dadosDoNovoAgendamento(contatoDaReserva, {
                novoDepoisDaReserva,
                lojaId: shop.id,
                usuarioId: authedUser?.id ?? null,
              })
            }
            onEnvio={iniciarEnvio}
            onBooked={(c, contato) => {
              clearBookingDraft();
              setDadosDigitados(null);
              setContatoDaReserva(
                contato ? { contato, lojaId: shop.id, usuarioId: authedUser?.id ?? null } : null,
              );
              setNovoDepoisDaReserva(false);
              registrarHorarioMarcado();
              vibrar();
              setConfirmation(c);
            }}
            onHorarioOcupado={(dados) =>
              // volta à etapa de horário do MESMO dia; a lista é buscada de novo
              // (a etapa remonta), então o horário ocupado já não aparece. Sem
              // rolagem: o aviso recebe o foco e já entra na tela.
              voltarPorHorarioOcupado(
                dados,
                { semPreferencia },
                {
                  guardarDados: setDadosDigitados,
                  limparProfissional: () => setProfessional(null),
                  limparHorario: () => setSlot(null),
                  ajustarRascunho: ({ semPreferencia: sem }) => {
                    const rascunho = readBookingDraft(shopSlug);
                    if (rascunho) writeBookingDraft(rascunhoAposHorarioOcupado(rascunho, sem));
                  },
                  ligarAviso: () => setHorarioOcupado(true),
                  irParaEtapaDoHorario: () => setStep(3),
                },
              )
            }
          />
        )}
      </main>
      {/* some enquanto o rascunho troca a etapa do HTML: sem pular pela tela (CLS) */}
      <VitrineRodape oculto={restaurando} />
    </div>
  );
}
