import { formatMoney } from "@/lib/comum/format";
import { textoDoPreco, valorEfetivo, type ValorProprio } from "@/lib/agenda/valor-do-servico";
import { dataValida, instanteNaLoja, rotuloDia } from "@/lib/shop-clock";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  ehConflitoGoogle,
  ehForaDoExpediente,
  mensagemDoAgendarComPacote,
  type RespostaAgendarComPacote,
} from "@/lib/agenda-acoes";
import {
  ConfirmarConflitoGoogle,
  type MotivoDoAviso,
} from "@/components/agenda/confirmar-conflito-google";
import { Button } from "@/components/ui/button";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { avisoDoIntervaloParaEquipe } from "@/lib/agenda/intervalo-entre-sessoes";
import { listClientPackagesForService } from "@/lib/financeiro/packages.functions";
import { findOrCreateClientByPhone } from "@/lib/clientes/clients-quick-create";
import { BuscaDeCliente } from "@/components/agenda/busca-de-cliente";
import {
  SugestoesDeHorario,
  type EstadoDasSugestoes,
} from "@/components/agenda/sugestoes-de-horario";
import { horariosPerto } from "@/lib/agenda/horarios-perto";
import { useBuscaDeClientes } from "@/hooks/use-busca-de-clientes";
import { formatPhone, normalizePhone } from "@/lib/comum/format";
import { MENSAGEM_TELEFONE_INVALIDO, telefoneNacional } from "@/lib/comum/phone";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

type ClientLite = { id: string; name: string };
/** Um agendamento rápido já validado, do jeito que vai ao banco (e se repete igual). */
type PedidoRapido = {
  /** abertura do diálogo em que o pedido nasceu (ver geracaoRef) */
  geracao: number;
  loja: string;
  profissional: string;
  servico: string;
  cliente: string;
  inicio: string;
  fim: string;
  preco: number;
  pacote: string | null;
  /** os avisos que a equipe já confirmou para ESTE pedido */
  confirmados: Record<MotivoDoAviso, boolean>;
};
type ServiceLite = {
  id: string;
  name: string;
  price: number;
  duration_minutes: number;
  preco_tipo: string;
};
type PackageOption = {
  id: string;
  total_sessions: number;
  sessions_used: number;
  expires_at: string | null;
  status: string;
  service_packages: { name: string; service_ids?: string[] } | null;
};

/** Os códigos de conflito que o banco decide: o horário está ocupado ou bloqueado. */
function ehConflitoDeHorario(code: string | null | undefined): boolean {
  return code === "slot_taken" || code === "blocked";
}

export function QuickBookingDialog({
  open,
  onOpenChange,
  shopId,
  date,
  professionalId,
  startTime,
  onCreated,
  professionals,
  onProfessionalChange,
  telefoneInicial,
  retorno,
  fuso,
  encaixe = false,
  onDateChange,
}: {
  open: boolean;
  onOpenChange: (b: boolean) => void;
  shopId: string | undefined;
  date: string;
  professionalId: string | null;
  startTime: string; // HH:MM
  onCreated: () => void;
  /**
   * Com mais de um profissional, o diálogo deixa escolher. É a alternativa de alvo grande à
   * grade densa da agenda (24 px): sem isto, o botão "Novo" só reservava no primeiro.
   */
  professionals?: ReadonlyArray<{ id: string; name: string }>;
  onProfessionalChange?: (id: string) => void;
  /** Aberto a partir de um alerta humano: já procura o telefone e, sem ficha, oferece cadastrar. */
  telefoneInicial?: string | null;
  /** Aberto pelo "Marcar retorno": já vem com o cliente e o serviço do atendimento. Só vale na `loja` de onde saiu. */
  retorno?: { loja: string; cliente: ClientLite; servicoId: string };
  /** Fuso da loja (shops.timezone): o horário digitado é o do relógio dela. */
  fuso: string;
  /** Aberto pelo "Encaixar": o diálogo é o mesmo, com o nome que a pessoa tocou. */
  encaixe?: boolean;
  /** Com isto, o diálogo deixa escolher o dia (onde a tela não mostra um dia por vez). */
  onDateChange?: (dia: string) => void;
}) {
  const doRamo = useTextoDoRamo();
  const [services, setServices] = useState<ServiceLite[]>([]);
  const [proprios, setProprios] = useState<
    Array<{ service_id: string; professional_id: string } & ValorProprio>
  >([]);
  // o escolhido vem preso à loja em que foi escolhido: em outra ele não existe,
  // já no primeiro desenho da troca
  const [escolha, setEscolha] = useState<(ClientLite & { loja: string | undefined }) | null>(null);
  const escolhido = escolha && escolha.loja === shopId ? escolha : null;
  const clientId = escolhido?.id ?? "";
  const setEscolhido = (c: ClientLite | null) =>
    setEscolha(c ? { id: c.id, name: c.name, loja: shopId } : null);
  const [newClientMode, setNewClientMode] = useState(false);
  const [newClientName, setNewClientName] = useState("");
  const [newClientPhone, setNewClientPhone] = useState("");
  // o telefone digitado já é de uma ficha da loja: nada é marcado sem a resposta
  const [jaExiste, setJaExiste] = useState<(ClientLite & { loja: string }) | null>(null);
  const campoDoTelefone = useRef<HTMLInputElement>(null);
  const [serviceId, setServiceId] = useState<string>("");
  const [time, setTime] = useState<string>(startTime);
  // horário ocupado (A5): os livres mais perto do pedido; só trocam o campo, quem grava é o Salvar
  const [sugestoes, setSugestoes] = useState<EstadoDasSugestoes | null>(null);
  const campoDoHorario = useRef<HTMLInputElement>(null);
  // cada busca tem o seu número: mudar o serviço, o profissional ou o dia (ou buscar de novo) torna a
  // resposta de uma busca anterior obsoleta
  const buscaDeHorarios = useRef(0);
  useEffect(() => {
    buscaDeHorarios.current += 1;
    setSugestoes(null);
  }, [serviceId, professionalId, date, shopId]);
  const [saving, setSaving] = useState(false);
  // o banco pediu a confirmação de um aviso (agenda do Google ou fora do
  // expediente): a equipe decide; o pedido recusado fica guardado para repetir
  // IGUAL, com mais esse aviso confirmado
  const [pedeAviso, setPedeAviso] = useState<{
    p: PedidoRapido;
    motivo: MotivoDoAviso;
    detalhe?: string;
  } | null>(null);
  // loja em vigor AGORA, conferida antes de repetir o pedido
  const lojaRef = useRef(shopId);
  lojaRef.current = shopId;
  // cada abertura (e cada troca de loja) é uma geração nova: a resposta de uma
  // chamada da abertura anterior que chegue atrasada não instala o aviso nesta, e
  // a confirmação só repete pedido da geração em vigor
  const geracaoRef = useRef(0);
  // fechar o diálogo ou trocar de loja esquece o aviso pendente e o cliente novo
  // digitado pela metade
  useEffect(() => {
    geracaoRef.current += 1;
    setPedeAviso(null);
    setSugestoes(null);
    setNewClientMode(false);
    setNewClientName("");
    setNewClientPhone("");
    setJaExiste(null);
  }, [open, shopId]);
  // uma vez por abertura: quem trocar o cliente ou o serviço fica com o que escolheu. Fechar esquece os dois, para a
  // próxima abertura não marcar para quem ficou daqui
  useEffect(() => {
    if (!open || !retorno || retorno.loja !== shopId) return;
    setEscolha({ id: retorno.cliente.id, name: retorno.cliente.name, loja: retorno.loja });
    setServiceId(retorno.servicoId);
    return () => {
      setEscolha(null);
      setServiceId("");
    };
  }, [open, shopId, retorno]);
  const [packages, setPackages] = useState<PackageOption[]>([]);
  const [usePackageId, setUsePackageId] = useState<string>("");
  const [leituraDoPacote, setLeituraDoPacote] = useState<{
    chave: string;
    estado: "lido" | "falhou" | "dispensado";
  } | null>(null);
  const [releituraDoPacote, setReleituraDoPacote] = useState(0);

  useEffect(() => {
    setTime(startTime);
  }, [startTime]);

  // o pacote nunca vem marcado de uma reserva anterior: o diálogo continua montado
  // entre aberturas e, com o mesmo cliente e serviço, a escolha antiga consumiria
  // outra sessão sem o operador escolher de novo (auditoria, rodada 5)
  useEffect(() => {
    setUsePackageId("");
  }, [open]);

  // clientes ou serviços que não carregaram: o diálogo diz, em vez de abrir com
  // as listas vazias como se a loja não tivesse nada (PLANO-BRIZU 2.3b)
  const [erroServicos, setErroServicos] = useState(false);
  const [releitura, setReleitura] = useState(0);
  const [lendoListas, setLendoListas] = useState(false);
  const busca = useBuscaDeClientes(open, shopId, releitura);
  const campoDaBusca = useRef<HTMLInputElement>(null);
  // o telefone do alerta entra na busca uma vez por abertura; sem ficha com ele,
  // o cadastro abre preenchido (também uma vez: quem voltar à busca fica nela)
  const telefoneDaBusca = telefoneInicial
    ? (telefoneNacional(telefoneInicial) ?? telefoneInicial)
    : null;
  const ofereceuCadastroRef = useRef(false);
  const { setTermo } = busca;
  useEffect(() => {
    ofereceuCadastroRef.current = false;
    if (open && telefoneDaBusca) setTermo(telefoneDaBusca);
  }, [open, shopId, telefoneDaBusca, setTermo]);
  const semFicha =
    open &&
    telefoneDaBusca !== null &&
    // o cadastro só se oferece com número que a loja aceita
    telefoneNacional(telefoneDaBusca) !== null &&
    busca.termo === telefoneDaBusca &&
    busca.respondido === telefoneDaBusca &&
    !busca.buscando &&
    !busca.erro &&
    busca.clientes.length === 0;
  useEffect(() => {
    if (!semFicha || !telefoneDaBusca || ofereceuCadastroRef.current) return;
    ofereceuCadastroRef.current = true;
    // quem já abriu o cadastro e digitou outro número fica com o que digitou
    setNewClientPhone((atual) =>
      atual && telefoneNacional(atual) !== telefoneDaBusca ? atual : formatPhone(telefoneDaBusca),
    );
    setNewClientMode(true);
  }, [semFicha, telefoneDaBusca]);
  const erroListas =
    busca.erro || erroServicos ? { clientes: busca.erro, servicos: erroServicos } : null;

  // abrir de novo (ou trocar de loja) começa sem o aviso da abertura anterior;
  // o Tentar de novo NÃO apaga o aviso: ele fica, com o botão desabilitado,
  // até a releitura responder (PLANO-BRIZU 2.3g)
  useEffect(() => {
    setErroServicos(false);
  }, [open, shopId]);

  useEffect(() => {
    if (!open || !shopId) return;
    let vivo = true;
    setLendoListas(true);
    // falha de rede (promessa rejeitada) conta como leitura que falhou
    const comoResposta = <T,>(p: PromiseLike<T>) =>
      Promise.resolve(p).catch(() => ({ data: null, error: { message: "falha de rede" } }));
    (async () => {
      const [s, v] = await Promise.all([
        comoResposta(
          supabase
            .from("services")
            .select("id, name, price, duration_minutes, preco_tipo")
            .eq("shop_id", shopId)
            .eq("active", true)
            .order("name"),
        ),
        // só quem tem preço ou duração próprios; o resto usa os do serviço
        comoResposta(
          supabase
            .from("professional_services")
            .select("service_id, professional_id, price, duration_minutes")
            .eq("shop_id", shopId)
            .or("price.not.is.null,duration_minutes.not.is.null"),
        ),
      ]);
      if (!vivo) return;
      setLendoListas(false);
      // sem os valores próprios a gravação seria recusada (preço ou duração diferentes)
      setErroServicos(Boolean(s.error ?? v.error));
      setProprios(v.data ?? []);
      setServices((s.data ?? []) as unknown as ServiceLite[]);
    })();
    return () => {
      vivo = false;
      setLendoListas(false);
    };
  }, [open, shopId, releitura]);

  // Carrega pacotes ativos do cliente que cobrem o serviço escolhido. Enquanto a
  // leitura deste pedido não responde, ou se ela falha, não se grava pelo preço
  // cheio: quem tem pacote pagaria duas vezes. Só a equipe pode seguir sem ela.
  useEffect(() => {
    setUsePackageId("");
    setPackages([]);
    setLeituraDoPacote(null);
    if (!open || !shopId || !clientId || !serviceId) return;
    const chave = `${shopId}:${clientId}:${serviceId}`;
    let vivo = true;
    (async () => {
      try {
        const rows = await listClientPackagesForService({
          data: { shopId, clientId, serviceId },
        });
        if (!vivo) return;
        setPackages((rows ?? []) as PackageOption[]);
        setLeituraDoPacote({ chave, estado: "lido" });
      } catch (e) {
        logger.error("[agenda] pacotes do cliente não carregaram", resumoDoErro(e));
        if (vivo) setLeituraDoPacote({ chave, estado: "falhou" });
      }
    })();
    return () => {
      vivo = false;
    };
  }, [open, shopId, clientId, serviceId, releituraDoPacote]);

  // o que a leitura diz do pedido que está na tela agora (nunca do anterior)
  const chaveDoPacote =
    shopId && clientId && serviceId ? `${shopId}:${clientId}:${serviceId}` : null;
  const pacote =
    chaveDoPacote === null
      ? "lido"
      : leituraDoPacote?.chave === chaveDoPacote
        ? leituraDoPacote.estado
        : "lendo";
  const pacotePendente = pacote === "lendo" || pacote === "falhou";

  // cada serviço com o preço e a duração do profissional deste horário (o que o banco vai gravar)
  const servicosComValor = services.map((s) => ({
    ...s,
    ...valorEfetivo(
      s,
      proprios.find((v) => v.service_id === s.id && v.professional_id === professionalId),
    ),
  }));

  /** `confirmado`: a ficha que a equipe aceitou usar no lugar do cadastro. */
  async function save(confirmado?: string) {
    if (!shopId || !serviceId || !professionalId) {
      toast.error("Selecione serviço e profissional.");
      return;
    }
    // dia, hora e serviço validados ANTES de qualquer gravação (criar cliente, reservar)
    if (!dataValida(date) || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) {
      toast.error("Escolha um dia e um horário válidos.");
      return;
    }
    if (!services.some((s) => s.id === serviceId)) {
      toast.error("Selecione serviço e profissional.");
      return;
    }
    // a abertura em que ESTE pedido nasceu, capturada antes de qualquer espera
    const geracao = geracaoRef.current;
    // "Marcar para…" grava na hora, antes de a tela ler os pacotes dessa ficha: confere
    // aqui. Com pacote (ou sem resposta) a equipe decide na tela, e nada é gravado.
    if (confirmado) {
      setSaving(true);
      let livre = false;
      try {
        const rows = await listClientPackagesForService({
          data: { shopId, clientId: confirmado, serviceId },
        });
        livre = !rows?.length;
      } catch (e) {
        logger.error("[agenda] pacotes do cliente não carregaram", resumoDoErro(e));
      }
      if (geracao !== geracaoRef.current || !livre) {
        setSaving(false);
        if (geracao === geracaoRef.current) {
          toast.info("Nada foi marcado. Confira o pacote na tela e toque em Salvar.");
        }
        return;
      }
    } else if (!newClientMode && pacotePendente) return;
    let effectiveClientId = confirmado ?? clientId;
    if (newClientMode && !confirmado) {
      try {
        setSaving(true);
        const res = await findOrCreateClientByPhone({
          shopId,
          name: newClientName,
          phone: newClientPhone,
        });
        // fechou ou trocou de loja durante o cadastro: o pedido desta abertura
        // não segue (a ficha cadastrada fica; nenhum agendamento é tentado)
        if (geracao !== geracaoRef.current) {
          setSaving(false);
          return;
        }
        if (res.reused) {
          setSaving(false);
          setJaExiste({ id: res.id, name: res.name, loja: shopId });
          return;
        }
        effectiveClientId = res.id;
        setEscolhido({ id: res.id, name: res.name });
        setNewClientMode(false);
      } catch (e) {
        setSaving(false);
        toast.error(mensagemDeErroParaTela(e));
        return;
      }
    }
    if (!effectiveClientId) {
      setSaving(false);
      toast.error(doRamo("Selecione ou cadastre um cliente."));
      return;
    }
    const svc = servicosComValor.find((s) => s.id === serviceId);
    if (!svc) {
      setSaving(false);
      return;
    }
    // hora escolhida no relógio da loja (validada no início da gravação)
    const start = instanteNaLoja(date, time, fuso);
    const end = new Date(start.getTime() + svc.duration_minutes * 60000);
    await gravar({
      geracao,
      loja: shopId,
      profissional: professionalId,
      servico: serviceId,
      cliente: effectiveClientId,
      inicio: start.toISOString(),
      fim: end.toISOString(),
      preco: svc.price,
      pacote: usePackageId || null,
      confirmados: { google: false, expediente: false, intervalo: false },
    });
  }

  /** O horário pedido está ocupado (o banco decidiu): procura os livres mais perto, uma vez por recusa. */
  async function sugerir(p: PedidoRapido, pedido: string) {
    setSugestoes({ estado: "lendo" });
    const minha = ++buscaDeHorarios.current;
    const vale = () =>
      p.geracao === geracaoRef.current &&
      lojaRef.current === p.loja &&
      minha === buscaDeHorarios.current;
    try {
      const { getHorariosLivresParaAgendar } = await import("@/lib/availability.functions");
      const r = await getHorariosLivresParaAgendar({
        data: {
          shopId: p.loja,
          professionalId: p.profissional,
          serviceId: p.servico,
          dateISO: date,
        },
      });
      if (!vale()) return;
      const horarios = horariosPerto(r.horarios, pedido);
      setSugestoes(horarios.length > 0 ? { estado: "ok", horarios } : { estado: "vazio" });
    } catch {
      if (vale()) setSugestoes({ estado: "erro" });
    }
  }

  /**
   * Grava um pedido já validado. `p.confirmados`: os avisos que a equipe já viu e
   * confirmou (agenda do Google do profissional, decisão E1, 20261124002320; fora do
   * expediente da loja, decisão E2, 20261124002370); a repetição usa o MESMO pedido
   * que foi recusado, nunca o que estiver nos campos agora.
   */
  async function gravar(p: PedidoRapido) {
    setSaving(true);
    // o banco pediu confirmação de um aviso ainda não confirmado: pergunta (nada
    // gravado; com pacote, a sessão não foi gasta), se a abertura ainda é a atual
    const pedeConfirmacao = (code: string | null | undefined): boolean => {
      const motivo: MotivoDoAviso | null = ehForaDoExpediente(code)
        ? "expediente"
        : ehConflitoGoogle(code)
          ? "google"
          : null;
      if (!motivo || p.confirmados[motivo]) return false;
      if (p.geracao === geracaoRef.current) setPedeAviso({ p, motivo });
      return true;
    };
    let createdId: string | null = null;
    if (p.pacote) {
      /*
       * Com pacote: brizu_agendar_com_pacote (migração 20261124001940) cria o
       * atendimento (preço 0) E consome a sessão do pacote numa transação só — os dois
       * ou nenhum. Antes eram três chamadas (criar, consumir, "voltar o preço"), e o
       * consumo nem tinha permissão: todo agendamento com pacote virava cobrança cheia.
       * Falha de rede aqui não deixa estado pela metade: ou foi tudo, ou nada.
       */
      let r: RespostaAgendarComPacote;
      try {
        const { data, error } = await supabase.rpc("brizu_agendar_com_pacote", {
          _shop_id: p.loja,
          _professional_id: p.profissional,
          _service_id: p.servico,
          _client_id: p.cliente,
          _starts_at: p.inicio,
          _ends_at: p.fim,
          _client_package_id: p.pacote,
          _confirmar_google: p.confirmados.google,
          _confirmar_expediente: p.confirmados.expediente,
          _confirmar_intervalo: p.confirmados.intervalo,
        });
        if (error || !data) throw error ?? new Error("resposta vazia");
        r = data as RespostaAgendarComPacote;
      } catch {
        setSaving(false);
        toast.error(
          "Não deu para confirmar o agendamento com pacote. Confira na agenda antes de tentar de novo.",
        );
        // a resposta pode ter se perdido DEPOIS de gravado (atendimento criado e
        // sessão gasta): fecha e recarrega a agenda em vez de deixar "Salvar" pronto
        // para repetir e gastar outra sessão (auditoria, rodada 8)
        onOpenChange(false);
        onCreated();
        return;
      }
      if (!r.ok) {
        setSaving(false);
        if (r.code === "INTERVALO_SESSOES" && r.sessao && r.primeira_data) {
          const detalhe = avisoDoIntervaloParaEquipe({
            sessao: r.sessao,
            primeira_data: r.primeira_data,
          });
          if (p.geracao === geracaoRef.current) setPedeAviso({ p, motivo: "intervalo", detalhe });
          return;
        }
        if (pedeConfirmacao(r.code)) return;
        if (ehConflitoDeHorario(r.code)) void sugerir(p, time);
        toast.error(mensagemDoAgendarComPacote(r.code, fuso));
        return;
      }
      createdId = r.appointment_id;
      toast.success(`Agendamento criado pelo pacote. Sessões restantes: ${r.sessions_left}`);
    } else {
      const { bookAppointmentAdmin } = await import("@/lib/booking-admin.functions");
      let row: {
        ok: boolean;
        appointment_id: string | null;
        error: string | null;
        ate?: string | null;
      } | null = null;
      let error: { message: string } | null = null;
      try {
        row = await bookAppointmentAdmin({
          data: {
            shop_id: p.loja,
            professional_id: p.profissional,
            service_id: p.servico,
            client_id: p.cliente,
            starts_at: p.inicio,
            ends_at: p.fim,
            price: p.preco,
            notes: null,
            confirmar_google: p.confirmados.google,
            confirmar_expediente: p.confirmados.expediente,
          },
        });
      } catch (e) {
        error = { message: e instanceof Error ? e.message : "internal_error" };
      }
      if (error || !row || row.ok !== true) {
        setSaving(false);
        if (!error && pedeConfirmacao(row?.error)) return;
        if (!error && ehConflitoDeHorario(row?.error)) void sugerir(p, time);
        toast.error(
          mensagemDoAgendarComPacote(
            row?.error ?? error?.message ?? "internal_error",
            fuso,
            row?.ate,
          ),
        );
        return;
      }
      createdId = row.appointment_id;
      toast.success("Agendamento criado");
    }
    setSaving(false);
    if (createdId) {
      try {
        const { syncAppointmentToGoogle } = await import("@/lib/google/google-calendar.functions");
        void syncAppointmentToGoogle({ data: { appointmentId: createdId } }).catch(() => {});
      } catch {
        /* ignore */
      }
      try {
        const { notifyBookingForConversion } =
          await import("@/lib/sofia/sofia-sales-conversion.functions");
        void notifyBookingForConversion({
          data: { shopId: p.loja, appointmentId: createdId },
        }).catch(() => {});
      } catch {
        /* ignore */
      }
    }
    onOpenChange(false);
    onCreated();
  }

  // número completo que o banco recusaria: o aviso fica no campo
  const telefoneRuim =
    normalizePhone(newClientPhone).length >= 10 && !telefoneNacional(newClientPhone);
  // liga cada rótulo ao seu campo: sem isso o leitor de tela anuncia só "caixa"
  const idCampo = useId();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          {/* a data por extenso (PH-07): quem agenda vê para que dia está marcando; dentro do título, para o
              leitor de tela anunciar junto */}
          <DialogTitle>
            {encaixe ? "Encaixar" : "Novo agendamento"}
            {dataValida(date) ? (
              <span className="block text-sm font-medium capitalize text-muted-foreground">
                {rotuloDia(date, { weekday: "long", day: "numeric", month: "long" })}
              </span>
            ) : null}
          </DialogTitle>
        </DialogHeader>
        {erroListas && (
          <AvisoDeErro
            mensagem={`Não foi possível carregar ${
              erroListas.clientes && erroListas.servicos
                ? doRamo("os clientes e os serviços")
                : erroListas.clientes
                  ? doRamo("os clientes")
                  : "os serviços"
            } do estabelecimento.`}
            onTentar={() => {
              // desabilita já no clique: um toque duplo não dispara duas releituras
              setLendoListas(true);
              setReleitura((n) => n + 1);
            }}
            tentando={lendoListas || busca.lendo}
          />
        )}
        <div className="space-y-3">
          {professionals && professionals.length > 1 && onProfessionalChange && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${idCampo}-profissional`}>Profissional</Label>
              {/* travado enquanto salva: o aviso que voltar repetiria o pedido no profissional antigo */}
              <Select
                value={professionalId ?? ""}
                onValueChange={onProfessionalChange}
                disabled={saving}
              >
                <SelectTrigger id={`${idCampo}-profissional`} className="min-h-11">
                  <SelectValue placeholder="Selecione..." />
                </SelectTrigger>
                <SelectContent>
                  {professionals.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {onDateChange && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${idCampo}-dia`}>Dia</Label>
              <Input
                id={`${idCampo}-dia`}
                type="date"
                value={date}
                disabled={saving}
                onChange={(e) => onDateChange(e.target.value)}
              />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`${idCampo}-horario`}>Horário</Label>
            <Input
              id={`${idCampo}-horario`}
              ref={campoDoHorario}
              type="time"
              value={time}
              onChange={(e) => {
                setTime(e.target.value);
                // a busca em andamento era para o horário de antes: a resposta dela não vale mais
                buscaDeHorarios.current += 1;
                setSugestoes(null);
              }}
              step={900}
            />
          </div>
          {sugestoes ? (
            <SugestoesDeHorario
              sugestoes={sugestoes}
              onEscolher={(horario) => {
                setTime(horario);
                setSugestoes(null);
                campoDoHorario.current?.focus();
              }}
            />
          ) : null}
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              {/* o nome acessível vem do primitivo, que também define o id do campo:
                  por isso o clique no rótulo leva o foco por aqui, como um <label> */}
              <Label onClick={() => campoDaBusca.current?.focus()}>{doRamo("Cliente")}</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setNewClientMode((v) => !v);
                  setJaExiste(null);
                  if (!newClientMode) setEscolhido(null);
                }}
              >
                {newClientMode ? "Selecionar existente" : "+ Cadastrar novo"}
              </Button>
            </div>
            {newClientMode ? (
              <div className="grid gap-2 rounded-md border border-primary/30 bg-primary/5 p-3">
                <div className="grid gap-1.5">
                  <Label className="text-xs" htmlFor={`${idCampo}-nome`}>
                    Nome
                  </Label>
                  <Input
                    id={`${idCampo}-nome`}
                    value={newClientName}
                    onChange={(e) => setNewClientName(e.target.value)}
                    placeholder="Nome completo"
                    autoFocus
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs" htmlFor={`${idCampo}-telefone`}>
                    Telefone
                  </Label>
                  <Input
                    id={`${idCampo}-telefone`}
                    ref={campoDoTelefone}
                    value={newClientPhone}
                    onChange={(e) => {
                      setNewClientPhone(formatPhone(e.target.value));
                      setJaExiste(null);
                    }}
                    aria-invalid={telefoneRuim}
                    aria-describedby={`${idCampo}-telefone-dica`}
                    placeholder="(11) 91234-5678"
                    inputMode="tel"
                  />
                  <p
                    id={`${idCampo}-telefone-dica`}
                    className={`text-xs ${telefoneRuim ? "text-destructive" : "text-muted-foreground"}`}
                  >
                    {telefoneRuim
                      ? MENSAGEM_TELEFONE_INVALIDO
                      : normalizePhone(newClientPhone).length >= 10
                        ? "Telefone OK"
                        : "Inclua DDD + número"}
                  </p>
                </div>
                {jaExiste && jaExiste.loja === shopId && (
                  <div className="grid gap-2">
                    <p role="alert" className="break-words text-sm">
                      Este telefone já é de <strong>{jaExiste.name}</strong>.
                    </p>
                    <Button
                      type="button"
                      className="h-auto min-h-11 whitespace-normal"
                      disabled={saving}
                      onClick={() => {
                        setEscolhido({ id: jaExiste.id, name: jaExiste.name });
                        setNewClientMode(false);
                        setJaExiste(null);
                        void save(jaExiste.id);
                      }}
                    >
                      Marcar para {jaExiste.name}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => {
                        setJaExiste(null);
                        campoDoTelefone.current?.focus();
                      }}
                    >
                      Corrigir telefone
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <BuscaDeCliente
                busca={busca}
                campoRef={campoDaBusca}
                escolhido={escolhido}
                onEscolher={setEscolhido}
                onCadastrar={(termo) => {
                  // só número e sinais é telefone (mesma regra da busca)
                  const telefone = /^[\d\s()+.-]+$/.test(termo);
                  setNewClientName(telefone ? "" : termo);
                  setNewClientPhone(telefone ? formatPhone(telefoneNacional(termo) ?? termo) : "");
                  setEscolhido(null);
                  setNewClientMode(true);
                }}
              />
            )}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${idCampo}-servico`}>Serviço</Label>
            <Select value={serviceId} onValueChange={setServiceId}>
              <SelectTrigger id={`${idCampo}-servico`}>
                <SelectValue placeholder="Selecione..." />
              </SelectTrigger>
              <SelectContent>
                {servicosComValor.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}, {s.duration_minutes}min, {textoDoPreco(s.price, s.preco_tipo)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {pacote === "lendo" && (
            <p role="status" className="text-xs text-muted-foreground">
              Conferindo os pacotes…
            </p>
          )}
          {pacote === "falhou" && chaveDoPacote && (
            <div className="grid gap-2">
              <AvisoDeErro
                mensagem="Não foi possível conferir se há pacote para este serviço."
                onTentar={() => setReleituraDoPacote((n) => n + 1)}
                principal
              />
              <Button
                type="button"
                variant="ghost"
                className="h-auto min-h-11 whitespace-normal"
                onClick={() => setLeituraDoPacote({ chave: chaveDoPacote, estado: "dispensado" })}
              >
                Marcar sem conferir o pacote
              </Button>
            </div>
          )}
          {pacote === "dispensado" && (
            <p role="status" className="text-xs text-muted-foreground">
              Pacote não conferido: será cobrado o preço cheio.
            </p>
          )}
          {packages.length > 0 && (
            <div className="grid gap-1.5 rounded-md border border-primary/30 bg-primary/5 p-3">
              <Label htmlFor={`${idCampo}-pacote`}>Usar sessão de pacote? (zera o preço)</Label>
              <Select
                value={usePackageId || "none"}
                onValueChange={(v) => setUsePackageId(v === "none" ? "" : v)}
              >
                <SelectTrigger id={`${idCampo}-pacote`}>
                  <SelectValue placeholder="Não usar pacote" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">
                    Não usar pacote (cobrar{" "}
                    {formatMoney(servicosComValor.find((s) => s.id === serviceId)?.price ?? 0)})
                  </SelectItem>
                  {packages.map((p) => {
                    const left = p.total_sessions - p.sessions_used;
                    const name = p.service_packages?.name ?? "Pacote";
                    return (
                      <SelectItem key={p.id} value={p.id}>
                        {name} ({left}/{p.total_sessions} restantes)
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              {usePackageId &&
                (() => {
                  const p = packages.find((x) => x.id === usePackageId);
                  if (!p) return null;
                  const left = p.total_sessions - p.sessions_used;
                  const afterUse = left - 1;
                  return (
                    <p className="text-xs text-muted-foreground">
                      Esta reserva consumirá 1 sessão. Restarão <strong>{afterUse}</strong> de{" "}
                      {p.total_sessions} após confirmar.
                    </p>
                  );
                })()}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          {/* sem argumento: o evento do clique não pode virar uma confirmação */}
          <Button onClick={() => void save()} disabled={saving || pacotePendente}>
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
      <ConfirmarConflitoGoogle
        aberto={pedeAviso !== null}
        acao="marcar"
        motivo={pedeAviso?.motivo}
        lojaId={pedeAviso?.p.loja}
        detalhe={pedeAviso?.detalhe}
        onCancelar={() => setPedeAviso(null)}
        onConfirmar={() => {
          const aviso = pedeAviso;
          setPedeAviso(null);
          if (!aviso) return;
          const { p, motivo } = aviso;
          if (!open || lojaRef.current !== p.loja || p.geracao !== geracaoRef.current) {
            toast.error(
              "O estabelecimento mudou no meio da operação. O agendamento não foi criado.",
            );
            return;
          }
          // o MESMO pedido, com mais este aviso confirmado
          void gravar({ ...p, confirmados: { ...p.confirmados, [motivo]: true } });
        }}
      />
    </Dialog>
  );
}
