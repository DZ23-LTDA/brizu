/**
 * Etapa de dados e envio do agendamento. Fica fora do arquivo das outras etapas
 * porque traz a validação (zod) e o resolver do formulário: o /agendar só a
 * baixa quando a pessoa escolhe o serviço (G6 item 9), em segundo plano.
 * Quem usa passa por PassoDeDadosSobDemanda, que só mostra o formulário depois
 * de carregado: nunca há envio sem a validação.
 */
import type { BookingConfirmationData } from "./BookingConfirmation";
import { useState, useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "@/lib/aviso";
import { useForm, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { ServicoComValor } from "@/lib/agenda/precos-publicos";
import { Professional, Shop } from "@/integrations/supabase/types-helpers";
import { supabase } from "@/integrations/supabase/client";
import { Slot } from "@/lib/slots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ID_DO_RESUMO, TOQUE, ENTRADA_DA_ETAPA, rotuloDoEnvio } from "./passos";
import { NUMERO_BLOQUEADO } from "@/lib/atendimento/mensagens-whatsapp";
import { formatPhone, normalizePhone } from "@/lib/comum/format";
import { normalizarApelido } from "@/lib/comum/apelido";
import {
  atendidoDoEnvio,
  declaracaoDoEnvio,
  bookingClientSchema,
  criarBookingClientSchema,
  MENSAGEM_DECLARACAO,
  MENSAGEM_DECLARACAO_MUDOU,
  type BookingClientInput,
} from "@/lib/comum/validation";
import {
  DECLARACAO_DO_RESPONSAVEL,
  escolherParaQuem,
  textoDaDeclaracao,
  type DeclaracaoDoResponsavel,
} from "@/lib/atendimento/declaracao-do-responsavel";
import { ParaQuemEOHorario } from "./ParaQuemEOHorario";
import {
  esquecerTentativa,
  guardarTentativa,
  keyForBookingAttempt,
  lerTentativaGuardada,
  resumoDoPedido,
  type BookingAttempt,
} from "@/lib/booking-idempotency";
import {
  esquecerDadosLembrados,
  lembrarDados,
  lerDadosLembrados,
} from "@/lib/comum/dados-lembrados";
import { TurnstileWidget, type TurnstileHandle } from "@/components/turnstile-widget";
import {
  formatarReais,
  guardarCompromissoDoPagamento,
  guardarLojaDoPagamento,
  guardarToken,
  mensagemDoMotivo,
  novaChaveDePagamento,
  previsaoDaCobranca,
  urlDoCheckoutValida,
  type PrevisaoDaCobranca,
  type RespostaDoPagamento,
} from "@/lib/financeiro/pagamento-agendamento";
import { resgatarCupomNoAgendamento } from "@/lib/financeiro/resgatar-cupom-no-agendamento";
import { formatQuando, fusoValido } from "@/lib/comum/datetime";
import { criarTentativa, enderecoDoLogin, LIMITE_DO_ENVIO_MS } from "./tentativa";
import type { DadosDigitados, EnvioEmCurso } from "./BookingWizardSteps";
import type { ContatoDaReserva } from "./contato-da-reserva";
import { logger } from "@/lib/infra/logger";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { enderecoEscrito } from "@/lib/loja/contato-loja";
import { PoliticaDaLoja } from "@/components/shop/politica-da-loja";
import {
  CABECALHO_DA_PROVA,
  cabecalhoDaProva,
  esquecerProva,
  guardarProva,
  lerProva,
  provaGuardada,
  type ProvaDoNumero,
} from "@/lib/atendimento/prova-do-numero";
import { ConfirmarNumero } from "./ConfirmarNumero";
import { irParaSegundoFator } from "@/lib/conta/segundo-fator-na-entrada";

function semRespostaDoServidor(err: unknown): boolean {
  return err instanceof TypeError || (err as { name?: string } | null)?.name === "AbortError";
}

export function StepClientInfo({
  shop,
  service,
  professional,
  slot,
  authedUser,
  dadosIniciais,
  onBooked,
  onHorarioOcupado,
  onEnvio,
}: {
  shop: Shop;
  service: ServicoComValor;
  professional: Professional;
  slot: Slot;
  authedUser: { id: string; email: string | null } | null;
  /** O que a pessoa já tinha digitado antes de o horário ser ocupado. */
  dadosIniciais?: DadosDigitados | null;
  /** `contato`: nome, telefone e e-mail desta reserva, para um novo agendamento na mesma página */
  onBooked: (c: BookingConfirmationData, contato?: ContatoDaReserva) => void;
  /**
   * F16: o horário foi ocupado por outra pessoa entre a escolha e o envio. Antes
   * só aparecia um toast e a pessoa ficava presa na tela de dados com o horário
   * perdido; agora quem chama volta à etapa de horário com aviso.
   */
  onHorarioOcupado: (dados: DadosDigitados) => void;
  /** Há um envio em curso: quem controla as etapas não deixa sair no meio. */
  onEnvio?: () => EnvioEmCurso;
}) {
  const bookingAttempt = useRef<BookingAttempt | null>(null);
  // a resposta só mexe na tela se ela ainda for a deste envio (TEC-23)
  const [envio] = useState(criarTentativa);
  const emCurso = useRef<EnvioEmCurso | null>(null);
  useEffect(
    () => () => {
      envio.invalidar();
      emCurso.current?.terminar();
    },
    [envio],
  );
  // "não sou robô": um token por tentativa (o servidor confere e ele só vale uma vez)
  // avisos que ficam na tela (um toast some e a pessoa não sabe o que fazer)
  // R61, fatia 2: o texto da confirmação desta página; se o servidor disser que
  // mudou, passa a ser o que ele mandou (e a caixa volta desmarcada)
  const [declaracao, setDeclaracao] = useState<DeclaracaoDoResponsavel>(DECLARACAO_DO_RESPONSAVEL);
  // recusa do servidor: o foco vai à caixa depois que a tela mostra o texto vigente
  // (o setError com shouldFocus não alcança a caixa de marcar do react-hook-form)
  const [focarDeclaracao, setFocarDeclaracao] = useState(0);
  useEffect(() => {
    if (focarDeclaracao) document.getElementById("declaracao-aceita")?.focus();
  }, [focarDeclaracao]);
  const [semResposta, setSemResposta] = useState(false);
  // o pedido que ficou sem resposta: "Tentar de novo" reenvia ESTE, mesmo se a pessoa editou os
  // campos depois (outro nome = outra chave, e o servidor diria "horário ocupado" sobre a
  // própria reserva que talvez já exista)
  const pedidoSemResposta = useRef<BookingClientInput | null>(null);
  const avisoRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (semResposta) avisoRef.current?.focus();
  }, [semResposta]);
  // 3448: o estabelecimento pede a confirmação do número. O pedido que espera é ESTE, mesmo se a página recarregar
  const [prova, setProva] = useState<ProvaDoNumero | null>(null);
  // "seguir" = acabou de confirmar, falta reenviar; "sim" = já reenviado, e o botão de sempre volta a valer
  const [numeroConfirmado, setNumeroConfirmado] = useState<"seguir" | "sim" | null>(null);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaAtivo, setCaptchaAtivo] = useState(false);
  const captchaRef = useRef<TurnstileHandle>(null);
  // B11.4: a loja cobra online por este serviço? (aviso antes de enviar)
  // undefined = consultando; null = não deu para saber
  const [previsao, setPrevisao] = useState<PrevisaoDaCobranca | null | undefined>(undefined);
  useEffect(() => {
    let vivo = true;
    void previsaoDaCobranca(shop.id, service.id, professional.id).then((p) => {
      if (vivo) setPrevisao(p);
    });
    return () => {
      vivo = false;
    };
  }, [shop.id, service.id, professional.id]);
  const cobraOnline = previsao?.cobraOnline === true;
  // sem a previsão, não dá para prometer "pagar no local": a loja pode cobrar online
  const previsaoIncerta = previsao === null;
  const consultandoPrevisao = previsao === undefined;
  const {
    register,
    handleSubmit,
    setValue,
    getValues,
    watch,
    clearErrors,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<BookingClientInput>({
    resolver: zodResolver(
      dadosIniciais?.perguntarParaQuem
        ? criarBookingClientSchema({
            exigeDeclaracao: DECLARACAO_DO_RESPONSAVEL.exigeConfirmacao,
            exigeParaQuem: true,
          })
        : bookingClientSchema,
    ),
    defaultValues: {
      name: dadosIniciais?.name,
      phone: dadosIniciais?.phone,
      email: dadosIniciais?.email || authedUser?.email || undefined,
      paymentMethod: "LOCAL",
      // D1: no novo agendamento depois de uma reserva, nenhuma das duas vem marcada
      paraOutraPessoa: dadosIniciais?.perguntarParaQuem
        ? undefined
        : (dadosIniciais?.paraOutraPessoa ?? false),
      atendidoNome: dadosIniciais?.atendidoNome ?? "",
    },
  });
  const escolhaParaQuem = watch("paraOutraPessoa");
  // D1: "para quem" sem escolha não tem campo registrado: o foco vai à primeira opção
  const focarParaQuem = (erros: FieldErrors<BookingClientInput>) => {
    if (erros.paraOutraPessoa) document.getElementById("para-mim")?.focus();
  };
  const paraOutraPessoa = escolhaParaQuem === true;
  const atendidoAtual = normalizarApelido(watch("atendidoNome"));
  const atendidoPreenchido = atendidoAtual !== null;
  // a confirmação é sobre a pessoa digitada: trocado ou apagado o nome, ela volta
  // desmarcada (apagado, a caixa também some). Espaços a mais não contam como troca.
  const atendidoConfirmado = useRef(atendidoAtual);
  useEffect(() => {
    if (atendidoConfirmado.current === atendidoAtual) return;
    atendidoConfirmado.current = atendidoAtual;
    if (getValues("declaracaoAceita")) {
      setValue("declaracaoAceita", false);
      clearErrors("declaracaoAceita");
    }
  }, [atendidoAtual, getValues, setValue, clearErrors]);
  // Quem entrou na conta não digita de novo o que a conta já sabe: nome e telefone
  // vêm da ficha dela. São os dados DA PRÓPRIA conta logada (a sessão prova quem
  // é), nunca os de outra pessoa; em aparelho compartilhado, quem não está
  // logado continua só com o "Usar meus dados salvos". Só preenche o que está
  // vazio, nunca por cima do que a pessoa digitou ou restaurou. Falha de leitura
  // = formulário em branco, como sempre.
  const [preenchidoPelaConta, setPreenchidoPelaConta] = useState(false);
  // o que a conta pôs nos campos: se a conta muda ou sai, isso é desfeito (nunca fica
  // nome e telefone de uma pessoa num agendamento de outra)
  const veioDaConta = useRef<{ name?: string; phone?: string } | null>(null);
  const contaId = authedUser?.id ?? null;
  useEffect(() => {
    if (!contaId) return;
    let vivo = true;
    void (async () => {
      try {
        // 3661: o contato (nome, telefone) das PRÓPRIAS fichas vem pela função (o GRANT de coluna
        // vale também para a leitura da própria pessoa); a função já traz as 10 mais recentes da conta.
        const { data, error } = (await supabase.rpc("brizu_meu_contato")) as unknown as {
          data: Array<{ name: string | null; phone: string | null; shop_id: string }> | null;
          error: { message: string } | null;
        };
        // a ficha desta loja primeiro; sem ela, a mais recente da conta
        const fichas = (data ?? []) as Array<{
          name: string | null;
          phone: string | null;
          shop_id: string;
        }>;
        const ficha = fichas.find((x) => x.shop_id === shop.id) ?? fichas[0];
        if (error || !ficha || !vivo) return;
        const atual = getValues();
        const nome = (ficha.name ?? "").trim().slice(0, 80);
        const telefone = ficha.phone ?? "";
        const posto: { name?: string; phone?: string } = {};
        if (!atual.name?.trim() && nome.length >= 2) {
          setValue("name", nome, { shouldValidate: true });
          posto.name = nome;
        }
        if (!atual.phone?.trim() && normalizePhone(telefone).length >= 10) {
          const formatado = formatPhone(telefone);
          setValue("phone", formatado, { shouldValidate: true });
          posto.phone = formatado;
        }
        if (posto.name || posto.phone) {
          veioDaConta.current = posto;
          setPreenchidoPelaConta(true);
        }
      } catch (e) {
        logger.warn("[agendar] dados da conta não lidos; formulário em branco", e);
      }
    })();
    return () => {
      vivo = false;
      // conta trocada ou saída com o passo aberto: desfaz só o que a conta antiga
      // pôs e a pessoa não mexeu
      const posto = veioDaConta.current;
      veioDaConta.current = null;
      if (posto) {
        const atual = getValues();
        if (posto.name !== undefined && atual.name === posto.name) setValue("name", "");
        if (posto.phone !== undefined && atual.phone === posto.phone) setValue("phone", "");
        setPreenchidoPelaConta(false);
      }
    };
  }, [contaId, shop.id, getValues, setValue]);
  // G6, Parte C (a): nome e telefone lembrados NESTE aparelho, só com o opt-in
  // ("Lembrar meus dados neste aparelho"). Nada aparece sozinho: em aparelho
  // compartilhado, quem chega só vê o botão "Usar meus dados salvos", nunca o
  // nome e o telefone de outra pessoa já digitados na tela.
  const [lembrar, setLembrar] = useState(false);
  const [temLembrados, setTemLembrados] = useState(false);
  // cupom de desconto no agendamento: só para quem entrou na conta (a RPC exige
  // auth e posse do atendimento) e só quando o pagamento é presencial — numa
  // cobrança online o valor já foi gerado no booking e o desconto iria para a
  // comanda, não para a cobrança. O resgate roda DEPOIS de criar o atendimento.
  const [cupom, setCupom] = useState("");
  const pagamentoAtual = watch("paymentMethod");
  const podeCupomNoAgendamento = !!authedUser && pagamentoAtual === "LOCAL";
  useEffect(() => {
    setTemLembrados(lerDadosLembrados() !== null);
  }, []);
  function usarLembrados() {
    const d = lerDadosLembrados();
    if (!d) {
      setTemLembrados(false);
      return;
    }
    setValue("name", d.nome, { shouldValidate: true });
    setValue("phone", formatPhone(d.telefone), { shouldValidate: true });
    setLembrar(true);
  }
  function esquecer() {
    // apaga só o que estava guardado; o que está digitado na tela fica
    esquecerDadosLembrados();
    setLembrar(false);
    setTemLembrados(false);
  }

  // Todos os visitantes usam o mesmo limite HTTP e a mesma mutação interna.
  // O navegador nunca recebe permissão direta para as RPCs de escrita.

  async function onSubmit(values: BookingClientInput) {
    if (captchaAtivo && !captcha) {
      toast.error("Confirme que você não é um robô e tente de novo.");
      return;
    }
    const naTela = envio.iniciar();
    let controle: EnvioEmCurso | null = null;
    const abortar = new AbortController();
    // o relógio de 30 s só começa quando a requisição vai sair (a sessão pode demorar antes)
    let limite: number | undefined;
    // só falha DEPOIS de a requisição sair é "sem resposta"; erro de código antes disso não é
    let requisicaoEnviada = false;
    pedidoSemResposta.current = null;
    setSemResposta(false);
    try {
      controle = onEnvio?.() ?? null;
      emCurso.current = controle;
      const phone = normalizePhone(values.phone);
      // R61: o nome de quem será atendido vai já normalizado; sem ele, o pedido é o de sempre
      const atendido = atendidoDoEnvio(values);
      const versaoConfirmada = declaracaoDoEnvio(values, declaracao);

      const payload = {
        shop_id: shop.id,
        professional_id: professional.id,
        service_id: service.id,
        starts_at: slot.start.toISOString(),
        ends_at: slot.end.toISOString(),
        guest: {
          name: values.name,
          phone,
          email: values.email || authedUser?.email || undefined,
        },
        notes: "Agendado via portal público",
        ...(values.observacao ? { observacao: values.observacao } : {}),
        ...(atendido ? { atendido_nome: atendido } : {}),
        ...(versaoConfirmada ? { declaracao_versao: versaoConfirmada } : {}),
      };
      // a chave sobrevive à página recarregada (com um resumo do pedido, sem dado pessoal):
      // se a rede cair depois de o servidor criar a reserva, repetir devolve a mesma reserva
      const resumo = await resumoDoPedido(payload);
      bookingAttempt.current = keyForBookingAttempt(
        bookingAttempt.current ?? (resumo ? lerTentativaGuardada(shop.id) : null),
        resumo ?? payload,
        () => crypto.randomUUID(),
      );
      if (resumo) guardarTentativa(shop.id, bookingAttempt.current);
      const chaveDesteEnvio = bookingAttempt.current.key;
      // logada: o servidor confere o token e só então usa a ficha com conta do
      // mesmo telefone (sem isso, a reserva entra numa ficha a conferir)
      const sessao = authedUser ? (await supabase.auth.getSession()).data.session : null;
      const provaDesteEnvio = authedUser ? null : provaGuardada(shop.id);
      requisicaoEnviada = true;
      limite = window.setTimeout(() => abortar.abort(), LIMITE_DO_ENVIO_MS);
      const resp = await fetch("/api/public/booking", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(sessao?.access_token ? { Authorization: `Bearer ${sessao.access_token}` } : {}),
          // a chave capturada ANTES do await: um envio concorrente pode ter trocado o ref
          "Idempotency-Key": chaveDesteEnvio,
          ...(provaDesteEnvio ? { [CABECALHO_DA_PROVA]: cabecalhoDaProva(provaDesteEnvio) } : {}),
          ...(captcha ? { "CF-Turnstile-Response": captcha } : {}),
        },
        body: JSON.stringify(payload),
        signal: abortar.signal,
      });
      const booked = (await resp.json().catch((e: unknown) => {
        // o limite estourou LENDO a resposta: o servidor pode ter criado a reserva, e isso
        // não pode virar um corpo vazio qualquer (a tela precisa oferecer "Tentar de novo")
        if (abortar.signal.aborted) throw e;
        return null;
      })) as {
        ok?: boolean;
        code?: string;
        appointment_id?: string;
        token?: string | null;
        pagamento?: RespostaDoPagamento | null;
        link_do_horario?: string | null;
        observacao_sem_confirmacao?: boolean;
        declaracao?: unknown;
        prova?: unknown;
      } | null;
      // a resposta chegou inteira: erro daqui em diante (ex.: ao lembrar os dados) não é "sem resposta"
      requisicaoEnviada = false;
      // o token já foi usado: a próxima tentativa precisa de outro
      captchaRef.current?.reset();
      // recusa de um envio que a pessoa já abandonou não interrompe o que ela faz agora
      if ((!resp.ok || !booked?.ok) && !naTela()) return;
      if (!resp.ok || !booked?.ok) {
        if (booked?.code === "CONFIRMAR_NUMERO") {
          const pedida = lerProva(booked.prova);
          if (!pedida) throw new Error("Não foi possível concluir o agendamento. Tente novamente.");
          guardarProva(shop.id, pedida);
          setNumeroConfirmado(null);
          setProva(pedida);
          return;
        }
        if (booked?.code === "CAPTCHA_REQUIRED" || booked?.code === "CAPTCHA_UNAVAILABLE") {
          // a tela pode estar com a configuração velha (ex.: deploy): reconsulta
          captchaRef.current?.recarregar();
        }
        if (booked?.code === "CAPTCHA_REQUIRED") {
          toast.error("Confirme que você não é um robô e tente de novo.");
          return;
        }
        if (booked?.code === "CAPTCHA_UNAVAILABLE") {
          toast.error("A verificação “não sou robô” está indisponível agora. Tente em instantes.");
          return;
        }
        if (
          booked?.code === "DECLARACAO_DESATUALIZADA" ||
          booked?.code === "DECLARACAO_OBRIGATORIA"
        ) {
          // nada foi criado: a confirmação vale para o texto vigente, que a página
          // passa a mostrar; a pessoa lê e marca de novo
          esquecerTentativa(shop.id, chaveDesteEnvio);
          if (bookingAttempt.current?.key === chaveDesteEnvio) bookingAttempt.current = null;
          const vigente = textoDaDeclaracao(booked);
          // o servidor recusou a versão e não mandou outra (ou mandou a mesma: app e
          // banco fora de passo, ver roteiro 1.73): pedir de novo só faria a pessoa
          // rodar em círculo
          if (
            booked.code === "DECLARACAO_DESATUALIZADA" &&
            (!vigente || vigente.versao === declaracao.versao)
          ) {
            throw new Error(
              "Não foi possível concluir o agendamento agora. Tente novamente mais tarde.",
            );
          }
          if (vigente) setDeclaracao(vigente);
          setValue("declaracaoAceita", false);
          setError("declaracaoAceita", {
            message: vigente ? MENSAGEM_DECLARACAO_MUDOU : MENSAGEM_DECLARACAO,
          });
          setFocarDeclaracao((n) => n + 1);
          return;
        }
        if (booked?.code === "SECOND_FACTOR_REQUIRED") {
          toast.error("Falta o código da segunda etapa para marcar com a sua conta.");
          irParaSegundoFator();
          return;
        }
        if (booked?.code === "SUPORTE_NAO_PODE") {
          toast.error("O acesso de suporte só permite ver: quem agenda é a própria pessoa.");
          return;
        }
        if (booked?.code === "TRY_AGAIN") {
          toast.error("Não foi possível concluir agora. Tente de novo em instantes.");
          return;
        }
        if (booked?.code === "OFFER_CHANGED") {
          toast.error(
            "Este serviço ou profissional mudou enquanto você agendava. Atualize a página e escolha de novo.",
          );
          return;
        }
        // o limite do convidado é da rede, dividida com outras pessoas; o de quem entrou é só dela
        if (resp.status === 429) {
          toast.error(
            authedUser
              ? "Você fez muitas tentativas. Tente de novo em uma hora."
              : "Muitas tentativas nesta rede. Entre na sua conta para marcar agora ou tente de novo em uma hora.",
          );
          return;
        }
        // o convite para entrar na conta já está na tela; aqui fica dito como seguir, junto do telefone. A frase é uma só para
        // o teto e para o PIX que venceu: dizer qual contaria a um estranho que o número tem horário marcado
        if (booked?.code === "ENTRE_PARA_MARCAR") {
          setError(
            "phone",
            {
              message:
                "Não deu para marcar com este telefone. Entre na sua conta para marcar ou fale com o estabelecimento.",
            },
            { shouldFocus: true },
          );
          return;
        }
        if (booked?.code === "FALE_COM_O_ESTABELECIMENTO") {
          setError("phone", { message: NUMERO_BLOQUEADO }, { shouldFocus: true });
          return;
        }
        // Conflito de horário volta à etapa de horário: BOOKING_CONFLICT e qualquer
        // outro 409, inclusive sem corpo legível ou com código novo. Só fica de
        // fora o 409 que sabidamente NÃO é horário (tentar de novo já saiu
        // acima; a chave de idempotência reaproveitada cai no erro
        // geral, porque voltar ao horário não resolveria).
        if (
          booked?.code === "BOOKING_CONFLICT" ||
          (resp.status === 409 && booked?.code !== "IDEMPOTENCY_CONFLICT")
        ) {
          // o aviso fica na etapa de horário (não some como um toast)
          onHorarioOcupado({
            name: values.name,
            phone: values.phone,
            email: values.email,
            paraOutraPessoa: values.paraOutraPessoa,
            atendidoNome: values.atendidoNome,
          });
          return;
        }
        throw new Error("Não foi possível concluir o agendamento. Tente novamente.");
      }

      if (!booked.appointment_id) {
        throw new Error("O servidor não confirmou o agendamento.");
      }
      // a reserva existe: a chave cumpriu o papel (pedido igual depois é outro agendamento)
      // só a chave DESTE envio: um envio mais novo pode ter gravado outra
      esquecerTentativa(shop.id, chaveDesteEnvio);
      esquecerProva(shop.id);
      if (bookingAttempt.current?.key === chaveDesteEnvio) bookingAttempt.current = null;
      // agendou: guarda (ou apaga) nome e telefone conforme a escolha do cliente
      // só grava com o opt-in; apagar é sempre ação explícita (desmarcar ou "Esquecer")
      // de um envio abandonado não: desfaria um "esquecer" ou o que veio depois
      if (lembrar && naTela()) lembrarDados({ nome: values.name, telefone: values.phone });

      // B11.4: a loja cobra online. O token de posse fica só nesta sessão do
      // navegador (nunca na URL); o pagamento é na página segura da Stripe.
      const pag = booked.pagamento;
      // Chave da URL da tela de pagamento (?p=): o id do pagamento da Stripe ou uma
      // chave opaca deste agendamento. Token e loja ficam só sob ela, então uma URL
      // antiga nunca mostra outro agendamento nem outra loja (G1).
      const chave = pag?.tipo === "checkout" ? pag.pagamentoId : novaChaveDePagamento();
      if (pag && pag.tipo !== "sem_cobranca" && booked.token) {
        guardarLojaDoPagamento({ slug: shop.slug, nome: shop.name }, booked.token, chave);
        // o horário vai junto: depois de pagar, a tela de pagamento confirmado
        // oferece o calendário
        guardarCompromissoDoPagamento(
          {
            id: booked.appointment_id,
            titulo: `${service.name} com ${professional.name} — ${shop.name}`,
            inicio: slot.start.toISOString(),
            fim: slot.end.toISOString(),
            local: enderecoEscrito(shop),
            detalhes: `${service.name} com ${professional.name}, ${formatQuando(slot.start, fusoValido(shop.timezone))}. Agendado pelo Brizu.`,
            fuso: fusoValido(shop.timezone),
          },
          booked.token,
          chave,
        );
      }
      if (booked.observacao_sem_confirmacao) {
        toast.warning(
          "Seu horário está marcado. Não conseguimos confirmar se a observação foi salva. Confira com a equipe no atendimento.",
          { duration: 30_000 },
        );
      }
      // Cupom no agendamento: roda DEPOIS de criar o atendimento. Falha aqui NÃO
      // desfaz o horário — a reserva vale e a tela diz com clareza que o desconto
      // não entrou. Só com conta (a RPC exige auth e posse) e sem cobrança online
      // (o valor dela já foi gerado no booking; o desconto iria para a comanda).
      let avisoDoCupom: BookingConfirmationData["avisoDoCupom"] = null;
      let precoFinalTexto = service.precoEmTexto;
      const codigoCupom = cupom.trim();
      const temCobrancaOnline = !!pag && pag.tipo !== "sem_cobranca";
      if (codigoCupom && authedUser && !temCobrancaOnline) {
        try {
          const r = await resgatarCupomNoAgendamento(booked.appointment_id, codigoCupom);
          if (r.ok) {
            precoFinalTexto = formatarReais(Math.round(r.preco * 100));
            avisoDoCupom = {
              tipo: "ok",
              texto: `${r.mensagem} Total com desconto: ${precoFinalTexto}.`,
            };
          } else {
            avisoDoCupom = {
              tipo: "aviso",
              texto: `Seu horário está marcado, mas o desconto não entrou: ${r.mensagem}`,
            };
          }
        } catch {
          avisoDoCupom = {
            tipo: "aviso",
            texto:
              "Seu horário está marcado, mas não foi possível aplicar o cupom agora. Fale com o estabelecimento.",
          };
        }
      } else if (codigoCupom && temCobrancaOnline) {
        avisoDoCupom = {
          tipo: "aviso",
          texto: "O cupom não entra numa cobrança online; use-o no pagamento presencial.",
        };
      }
      const agendado: BookingConfirmationData = {
        when: formatQuando(slot.start, fusoValido(shop.timezone)),
        serviceName: service.name,
        profName: professional.name,
        atendidoNome: atendido,
        precoEmTexto: precoFinalTexto,
        paymentMethod: values.paymentMethod,
        paymentStatus: "PENDING",
        agendamento: {
          id: booked.appointment_id,
          inicio: slot.start.toISOString(),
          fim: slot.end.toISOString(),
        },
        linkDoHorario: booked.link_do_horario ?? null,
        avisoDoCupom,
      };
      const contato: ContatoDaReserva = {
        name: values.name,
        phone: values.phone,
        email: values.email,
      };
      // Sucesso atrasado não se descarta (a reserva existe) nem se atribui à
      // escolha nova: avisa qual foi, sem trocar de tela nem apagar o rascunho dela.
      if (!naTela()) {
        let pagamento: string | null = null;
        if (pag?.tipo === "checkout" && booked.token && urlDoCheckoutValida(pag.url)) {
          guardarToken(booked.token, pag.pagamentoId);
          pagamento = pag.url;
        } else if (pag && pag.tipo !== "sem_cobranca" && booked.token) {
          guardarToken(booked.token, chave);
          pagamento = `/agendamento/pagamento?status=pendente&p=${chave}`;
        }
        const quem = `${service.name}, ${agendado.when}`;
        // cobrança por fazer não é "confirmado": a reserva cai se não for paga
        const falta =
          !!pagamento &&
          (pag?.tipo === "checkout" ||
            (pag?.tipo === "indisponivel" && pag.motivo === "tentar_de_novo"));
        const texto = falta
          ? `Horário reservado: ${quem}. Falta o pagamento para confirmar.`
          : `Agendamento confirmado: ${quem}.`;
        const url = pagamento;
        controle?.confirmadoForaDaTela(falta && url ? { texto, url } : undefined);
        toast.success(texto, {
          duration: 30_000,
          ...(falta && url
            ? { action: { label: "Pagar", onClick: () => window.location.assign(url) } }
            : agendado.linkDoHorario
              ? {
                  // o único jeito de ver, remarcar ou cancelar: não se perde no sucesso atrasado
                  action: {
                    label: "Ver meu horário",
                    onClick: () => window.location.assign(agendado.linkDoHorario!),
                  },
                }
              : {}),
        });
        return;
      }
      if (pag?.tipo === "checkout" && booked.token) {
        if (!urlDoCheckoutValida(pag.url)) {
          throw new Error("O endereço de pagamento recebido é inválido. Tente de novo.");
        }
        guardarToken(booked.token, pag.pagamentoId);
        // limpa o rascunho do assistente antes de sair (voltar não reabre o passo final)
        onBooked({ ...agendado, paymentMethod: "CARD" }, contato);
        window.location.assign(pag.url);
        return;
      }
      if (pag?.tipo === "indisponivel" && pag.motivo !== "tentar_de_novo") {
        // a loja não está recebendo online agora (ou é ambiente de testes): o
        // agendamento segue como os demais, com pagamento no local
        toast.message("Pagamento online indisponível", {
          description: `${mensagemDoMotivo(pag.motivo)} O agendamento foi feito; o pagamento será no local.`,
        });
        onBooked({ ...agendado, paymentMethod: "LOCAL" }, contato);
        return;
      }
      if (pag?.tipo === "indisponivel" && booked.token) {
        // agendamento feito, pagamento não abriu: a tela de pagamento explica e
        // oferece tentar de novo (a reserva do horário dura o prazo de pagar)
        guardarToken(booked.token, chave);
        onBooked(agendado);
        window.location.assign(
          `/agendamento/pagamento?status=pendente&motivo=${encodeURIComponent(pag.motivo)}&p=${chave}`,
        );
        return;
      }
      if (pag?.tipo === "ja_pago" && booked.token) {
        guardarToken(booked.token, chave);
        onBooked(agendado);
        window.location.assign(`/agendamento/pagamento?status=ok&p=${chave}`);
        return;
      }

      onBooked(agendado, contato);
    } catch (err) {
      captchaRef.current?.reset();
      if (naTela()) {
        if (requisicaoEnviada && semRespostaDoServidor(err)) {
          pedidoSemResposta.current = values;
          setSemResposta(true);
        } else toast.error(mensagemDeErroParaTela(err, "Erro ao agendar", { publico: true }));
      }
    } finally {
      window.clearTimeout(limite);
      controle?.terminar();
    }
  }

  // confirmado o número, o mesmo pedido segue sozinho; com o "não sou robô" ligado, espera o próximo token
  const reenviar = useRef(() => {});
  reenviar.current = () => void handleSubmit(onSubmit)();
  useEffect(() => {
    if (numeroConfirmado !== "seguir" || isSubmitting || (captchaAtivo && !captcha)) return;
    setNumeroConfirmado("sim");
    reenviar.current();
  }, [numeroConfirmado, isSubmitting, captchaAtivo, captcha]);
  function fecharProva() {
    esquecerProva(shop.id);
    setNumeroConfirmado(null);
    setProva(null);
  }

  return (
    <div className={`space-y-4 ${ENTRADA_DA_ETAPA}`}>
      <h1 className="titulo-tela" aria-describedby={ID_DO_RESUMO}>
        Seus dados
      </h1>
      <>
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {isSubmitting ? "Confirmando agendamento…" : ""}
        </p>
        {/* para todos, sem depender do número: um aviso só para quem tem conta diria isso a qualquer um (3411) */}
        {authedUser ? null : (
          <p className="text-sm text-muted-foreground" data-testid="convite-para-entrar">
            Já tem conta?{" "}
            <a
              href={enderecoDoLogin(shop.slug)}
              className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-2"
            >
              Entre para ver o horário no app e usar seus pontos
            </a>
          </p>
        )}
        <form
          onSubmit={handleSubmit(onSubmit, focarParaQuem)}
          className="grid gap-4"
          aria-busy={isSubmitting}
        >
          <ParaQuemEOHorario
            paraOutraPessoa={escolhaParaQuem ?? null}
            aoEscolher={(paraOutra) => escolherParaQuem({ setValue, clearErrors }, paraOutra)}
            register={register}
            errors={errors}
            declaracao={declaracao}
            atendidoPreenchido={atendidoPreenchido}
          />
          <div className="grid gap-1.5">
            <Label htmlFor="name">{paraOutraPessoa ? "Seu nome" : "Nome"}</Label>
            <Input
              id="name"
              {...register("name")}
              autoComplete="name"
              placeholder="Seu nome"
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? "name-erro" : undefined}
            />
            {errors.name && (
              <p id="name-erro" className="text-xs text-destructive">
                {errors.name.message}
              </p>
            )}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="phone">Telefone</Label>
            <Input
              id="phone"
              {...register("phone", {
                onChange: (e) => {
                  e.target.value = formatPhone(e.target.value);
                  // a prova é do número anterior
                  if (prova) fecharProva();
                },
              })}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="(11) 99999-0000"
              aria-invalid={errors.phone ? true : undefined}
              aria-describedby={errors.phone ? "phone-erro" : undefined}
            />
            {errors.phone && (
              <p id="phone-erro" className="text-xs text-destructive">
                {errors.phone.message}
              </p>
            )}
            {preenchidoPelaConta ? (
              <p className="text-xs text-muted-foreground" data-testid="dados-da-conta">
                Preenchemos com os dados da sua conta. Pode corrigir.
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="lembrar-dados"
              className="flex min-h-11 cursor-pointer items-center gap-2 text-sm"
            >
              <input
                id="lembrar-dados"
                type="checkbox"
                checked={lembrar}
                onChange={(e) => {
                  setLembrar(e.target.checked);
                  // desmarcar já apaga o que estava guardado: o opt-out vale na hora
                  if (!e.target.checked && temLembrados) {
                    esquecerDadosLembrados();
                    setTemLembrados(false);
                  }
                }}
                className="h-4 w-4 accent-primary"
              />
              Lembrar meus dados neste aparelho
            </label>
            {temLembrados && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={usarLembrados}>
                  Usar meus dados salvos
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={esquecer}>
                  Esquecer meus dados
                </Button>
              </div>
            )}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="observacao">Observação para o atendimento (opcional)</Label>
            <Textarea
              id="observacao"
              {...register("observacao")}
              maxLength={280}
              rows={2}
              placeholder="Ex.: tenho alergia a um produto, prefiro tesoura"
              aria-invalid={errors.observacao ? true : undefined}
              aria-describedby={errors.observacao ? "observacao-erro" : "observacao-ajuda"}
            />
            <p id="observacao-ajuda" className="text-xs text-muted-foreground">
              Até 280 caracteres. Escreva só o necessário: a equipe lê no horário. Não escreva
              detalhes de saúde aqui; se precisar, conte pessoalmente.
            </p>
            {errors.observacao && (
              <p id="observacao-erro" className="text-xs text-destructive">
                {errors.observacao.message}
              </p>
            )}
          </div>

          <div className="space-y-3 pt-2 border-t">
            <Label>Forma de pagamento</Label>
            {cobraOnline && previsao ? (
              <div className="p-3 rounded-lg border border-primary bg-primary/5">
                <div className="text-sm font-semibold">
                  Pagamento online: {formatarReais(previsao.valorCentavos)}
                </div>
                <div className="text-xs text-muted-foreground">
                  {previsao.meios.includes("pix") && previsao.meios.includes("card")
                    ? "Cartão ou Pix"
                    : previsao.meios.includes("pix")
                      ? "Pix"
                      : "Cartão"}
                  , na página segura da Stripe. Seu horário fica reservado enquanto você paga.
                </div>
              </div>
            ) : consultandoPrevisao ? (
              // guarda a altura do cartão "Pagar no estabelecimento" que vem a seguir (o
              // aviso de previsão incerta também): o botão e o rodapé não andam (CLS)
              <div className="flex min-h-[3.9rem] items-center">
                <p className="text-xs text-muted-foreground" aria-live="polite">
                  Verificando a forma de pagamento…
                </p>
              </div>
            ) : previsaoIncerta ? (
              <div className="flex min-h-[3.9rem] items-center">
                <p className="text-xs text-muted-foreground">
                  Se este estabelecimento cobrar online, você verá a página de pagamento logo depois
                  de agendar.
                </p>
              </div>
            ) : null}
            <div
              className={
                cobraOnline || previsaoIncerta || consultandoPrevisao ? "hidden" : "grid gap-2"
              }
            >
              <label className="flex items-center gap-3 p-3 rounded-lg border border-border bg-card cursor-pointer hover:border-primary transition has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                <input
                  type="radio"
                  {...register("paymentMethod")}
                  value="LOCAL"
                  className="sr-only"
                />
                <div className="flex-1">
                  <div className="text-sm font-semibold">Pagar no estabelecimento</div>
                  <div className="text-xs text-muted-foreground">Pague após o atendimento</div>
                </div>
              </label>
            </div>
          </div>

          {authedUser && (
            <div className="flex items-center justify-between text-xs text-muted-foreground pt-2">
              <span>Logado como:</span>
              <span className="font-medium text-foreground">{authedUser.email ?? "cliente"}</span>
            </div>
          )}

          {/* Cupom de desconto no agendamento. Só com conta e pagamento presencial
              (ver podeCupomNoAgendamento). Quem não entrou vê como usar, sem perder
              o horário: o link de login volta para cá e o rascunho fica guardado. */}
          {podeCupomNoAgendamento ? (
            <div className="grid gap-1.5">
              <Label htmlFor="cupom-agendamento">Cupom de desconto (opcional)</Label>
              <Input
                id="cupom-agendamento"
                value={cupom}
                onChange={(e) => setCupom(e.target.value.toUpperCase())}
                autoCapitalize="characters"
                autoComplete="off"
                inputMode="text"
                placeholder="Ex.: BRIZU10"
                className="uppercase"
                data-testid="campo-cupom-agendamento"
                aria-describedby="cupom-agendamento-ajuda"
              />
              <p id="cupom-agendamento-ajuda" className="text-xs text-muted-foreground">
                O desconto entra ao confirmar. Vale o maior entre o cupom e uma promoção ativa; se o
                cupom não valer, seu horário continua marcado.
              </p>
            </div>
          ) : !authedUser && pagamentoAtual === "LOCAL" ? (
            <p className="text-sm text-muted-foreground" data-testid="cupom-precisa-login">
              Tem um cupom de desconto?{" "}
              <a
                href={enderecoDoLogin(shop.slug)}
                className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-2"
              >
                Entre na sua conta
              </a>{" "}
              para usá-lo no agendamento — seu horário escolhido fica guardado.
            </p>
          ) : null}

          {/* a regra de cancelamento e de faltas, à vista ANTES de confirmar */}
          <PoliticaDaLoja slug={shop.slug} variante="etapa" />

          {/* PH-20: para que servem os dados, junto do botão que os envia */}
          <p className="text-xs text-muted-foreground" data-testid="finalidade-dos-dados">
            Seu nome e telefone vão para o estabelecimento, para marcar este horário e mandar os
            avisos sobre ele. Os demais usos e com quem compartilhamos estão na{" "}
            <a
              href="/politica"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2 hover:text-foreground"
            >
              Política de privacidade <span className="sr-only">(abre em nova aba)</span>
            </a>
          </p>

          {semResposta ? (
            <div
              ref={avisoRef}
              role="alert"
              tabIndex={-1}
              data-testid="aviso-sem-resposta"
              className="grid gap-3 rounded-md border border-status-aviso/30 bg-status-aviso-bg p-3 text-status-aviso-fg outline-none focus:ring-2 focus:ring-ring"
            >
              <p className="text-sm font-medium">Não recebemos a resposta do servidor.</p>
              <p className="text-xs">
                O agendamento pode ter sido feito. Tentar de novo é seguro: reenviamos exatamente o
                pedido anterior, e se ele já existir você o vê aqui, sem duplicar. Se mudar algum
                dado, é um pedido novo.
              </p>
              <Button
                type="button"
                className={TOQUE}
                onClick={() => {
                  const antes = pedidoSemResposta.current;
                  if (antes) {
                    setValue("name", antes.name);
                    setValue("phone", antes.phone);
                    setValue("email", antes.email ?? "");
                    // R61: o mesmo "para quem" e o mesmo nome, senão a chave muda
                    setValue("paraOutraPessoa", antes.paraOutraPessoa ?? false);
                    // o nome volta junto com a confirmação dele: não conta como troca
                    atendidoConfirmado.current = normalizarApelido(antes.atendidoNome);
                    setValue("atendidoNome", antes.atendidoNome ?? "");
                    setValue("declaracaoAceita", antes.declaracaoAceita ?? false);
                  }
                  void handleSubmit(onSubmit)();
                }}
                disabled={isSubmitting}
              >
                Tentar de novo
              </Button>
            </div>
          ) : null}
          {prova ? (
            <ConfirmarNumero
              shop={shop}
              prova={prova}
              telefone={getValues("phone")}
              concluindo={numeroConfirmado === "seguir" || isSubmitting}
              onConfirmada={() => setNumeroConfirmado("seguir")}
              onOutroCodigo={() => {
                fecharProva();
                void handleSubmit(onSubmit)();
              }}
              onCorrigir={() => {
                fecharProva();
                document.getElementById("phone")?.focus();
              }}
            />
          ) : null}
          <TurnstileWidget
            ref={captchaRef}
            acao="agendar"
            onToken={setCaptcha}
            onAtivo={setCaptchaAtivo}
          />
          <Button
            type="submit"
            // enquanto espera a mensagem, reenviar trocaria o código que a pessoa acabou de mandar
            disabled={
              isSubmitting || consultandoPrevisao || (prova !== null && numeroConfirmado === null)
            }
            className={`h-12 text-base ${TOQUE}`}
          >
            {isSubmitting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            {rotuloDoEnvio({
              previsaoConhecida: !previsaoIncerta && !consultandoPrevisao,
              cobrancaOnline:
                cobraOnline && previsao ? formatarReais(previsao.valorCentavos) : null,
              precoDoServico: service.precoEmTexto,
            })}
          </Button>
        </form>
      </>
    </div>
  );
}
