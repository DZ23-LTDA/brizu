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
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Service, Professional, Shop } from "@/integrations/supabase/types-helpers";
import { supabase } from "@/integrations/supabase/client";
import { Slot } from "@/lib/slots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ID_DO_RESUMO, TOQUE, ENTRADA_DA_ETAPA, rotuloDoEnvio } from "./passos";
import { formatMoney, formatPhone, normalizePhone } from "@/lib/comum/format";
import { bookingClientSchema, type BookingClientInput } from "@/lib/comum/validation";
import { keyForBookingAttempt, type BookingAttempt } from "@/lib/booking-idempotency";
import {
  esquecerDadosLembrados,
  lembrarDados,
  lerDadosLembrados,
} from "@/lib/comum/dados-lembrados";
import { TurnstileWidget, type TurnstileHandle } from "@/components/turnstile-widget";
import {
  formatarReais,
  guardarLojaDoPagamento,
  guardarToken,
  mensagemDoMotivo,
  novaChaveDePagamento,
  previsaoDaCobranca,
  urlDoCheckoutValida,
  type PrevisaoDaCobranca,
  type RespostaDoPagamento,
} from "@/lib/financeiro/pagamento-agendamento";
import { DEFAULT_TZ, formatQuando } from "@/lib/comum/datetime";
import { criarTentativa } from "./tentativa";
import type { DadosDigitados, EnvioEmCurso } from "./BookingWizardSteps";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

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
  service: Service;
  professional: Professional;
  slot: Slot;
  authedUser: { id: string; email: string | null } | null;
  /** O que a pessoa já tinha digitado antes de o horário ser ocupado. */
  dadosIniciais?: DadosDigitados | null;
  onBooked: (c: BookingConfirmationData) => void;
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
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaAtivo, setCaptchaAtivo] = useState(false);
  const captchaRef = useRef<TurnstileHandle>(null);
  // B11.4: a loja cobra online por este serviço? (aviso antes de enviar)
  // undefined = consultando; null = não deu para saber
  const [previsao, setPrevisao] = useState<PrevisaoDaCobranca | null | undefined>(undefined);
  useEffect(() => {
    let vivo = true;
    void previsaoDaCobranca(shop.id, service.id).then((p) => {
      if (vivo) setPrevisao(p);
    });
    return () => {
      vivo = false;
    };
  }, [shop.id, service.id]);
  const cobraOnline = previsao?.cobraOnline === true;
  // sem a previsão, não dá para prometer "pagar no local": a loja pode cobrar online
  const previsaoIncerta = previsao === null;
  const consultandoPrevisao = previsao === undefined;
  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<BookingClientInput>({
    resolver: zodResolver(bookingClientSchema),
    defaultValues: {
      name: dadosIniciais?.name,
      phone: dadosIniciais?.phone,
      email: dadosIniciais?.email || authedUser?.email || undefined,
      paymentMethod: "LOCAL",
    },
  });
  // G6, Parte C (a): nome e telefone lembrados NESTE aparelho, só com o opt-in
  // ("Lembrar meus dados neste aparelho"). Nada aparece sozinho: em aparelho
  // compartilhado, quem chega só vê o botão "Usar meus dados salvos", nunca o
  // nome e o telefone de outra pessoa já digitados na tela.
  const [lembrar, setLembrar] = useState(false);
  const [temLembrados, setTemLembrados] = useState(false);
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
    try {
      controle = onEnvio?.() ?? null;
      emCurso.current = controle;
      const phone = normalizePhone(values.phone);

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
      };
      bookingAttempt.current = keyForBookingAttempt(bookingAttempt.current, payload, () =>
        crypto.randomUUID(),
      );
      // logada: o servidor confere o token e só então usa a ficha com conta do
      // mesmo telefone (sem isso, a ficha com conta não aceita o agendamento)
      const sessao = authedUser ? (await supabase.auth.getSession()).data.session : null;
      const resp = await fetch("/api/public/booking", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(sessao?.access_token ? { Authorization: `Bearer ${sessao.access_token}` } : {}),
          "Idempotency-Key": bookingAttempt.current.key,
          ...(captcha ? { "CF-Turnstile-Response": captcha } : {}),
        },
        body: JSON.stringify(payload),
      });
      const booked = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        code?: string;
        appointment_id?: string;
        token?: string | null;
        pagamento?: RespostaDoPagamento | null;
      } | null;
      // o token já foi usado: a próxima tentativa precisa de outro
      captchaRef.current?.reset();
      // recusa de um envio que a pessoa já abandonou não interrompe o que ela faz agora
      if ((!resp.ok || !booked?.ok) && !naTela()) return;
      if (!resp.ok || !booked?.ok) {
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
        if (booked?.code === "PHONE_HAS_ACCOUNT") {
          toast.error(
            authedUser
              ? "Esse telefone está ligado a outra conta, ou sua sessão expirou. Entre de novo na conta dona do telefone."
              : "Esse telefone já tem cadastro com conta no Brizu. Entre na sua conta para agendar.",
          );
          return;
        }
        if (booked?.code === "TRY_AGAIN") {
          toast.error("Não foi possível concluir agora. Tente de novo em instantes.");
          return;
        }
        // Conflito de horário volta à etapa de horário: BOOKING_CONFLICT e qualquer
        // outro 409, inclusive sem corpo legível ou com código novo. Só fica de
        // fora o 409 que sabidamente NÃO é horário (telefone com conta e tentar de
        // novo já saíram acima; a chave de idempotência reaproveitada cai no erro
        // geral, porque voltar ao horário não resolveria).
        if (
          booked?.code === "BOOKING_CONFLICT" ||
          (resp.status === 409 && booked?.code !== "IDEMPOTENCY_CONFLICT")
        ) {
          // o aviso fica na etapa de horário (não some como um toast)
          onHorarioOcupado({ name: values.name, phone: values.phone, email: values.email });
          return;
        }
        throw new Error("Não foi possível concluir o agendamento. Tente novamente.");
      }

      if (!booked.appointment_id) {
        throw new Error("O servidor não confirmou o agendamento.");
      }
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
      }
      const agendado: BookingConfirmationData = {
        when: formatQuando(slot.start, shop.timezone || DEFAULT_TZ),
        serviceName: service.name,
        profName: professional.name,
        price: service.price,
        paymentMethod: values.paymentMethod,
        paymentStatus: "PENDING",
        agendamento: {
          id: booked.appointment_id,
          inicio: slot.start.toISOString(),
          fim: slot.end.toISOString(),
        },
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
        onBooked({ ...agendado, paymentMethod: "CARD" });
        window.location.assign(pag.url);
        return;
      }
      if (pag?.tipo === "indisponivel" && pag.motivo !== "tentar_de_novo") {
        // a loja não está recebendo online agora (ou é ambiente de testes): o
        // agendamento segue como os demais, com pagamento no local
        toast.message("Pagamento online indisponível", {
          description: `${mensagemDoMotivo(pag.motivo)} O agendamento foi feito; o pagamento será no local.`,
        });
        onBooked({ ...agendado, paymentMethod: "LOCAL" });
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

      onBooked(agendado);
    } catch (err) {
      captchaRef.current?.reset();
      if (naTela()) toast.error(mensagemDeErroParaTela(err, "Erro ao agendar", { publico: true }));
    } finally {
      controle?.terminar();
    }
  }

  return (
    <div className={`space-y-4 ${ENTRADA_DA_ETAPA}`}>
      <h1 className="text-2xl font-bold" aria-describedby={ID_DO_RESUMO}>
        Seus dados
      </h1>
      <>
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {isSubmitting ? "Confirmando agendamento…" : ""}
        </p>
        <form onSubmit={handleSubmit(onSubmit)} className="grid gap-4" aria-busy={isSubmitting}>
          <div className="grid gap-1.5">
            <Label htmlFor="name">Nome</Label>
            <Input
              id="name"
              {...register("name")}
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
                },
              })}
              placeholder="(11) 99999-0000"
              aria-invalid={errors.phone ? true : undefined}
              aria-describedby={errors.phone ? "phone-erro" : undefined}
            />
            {errors.phone && (
              <p id="phone-erro" className="text-xs text-destructive">
                {errors.phone.message}
              </p>
            )}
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
                  Se esta loja cobrar online, você verá a página de pagamento logo depois de
                  agendar.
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

          <TurnstileWidget
            ref={captchaRef}
            acao="agendar"
            onToken={setCaptcha}
            onAtivo={setCaptchaAtivo}
          />
          <Button
            type="submit"
            disabled={isSubmitting || consultandoPrevisao}
            className={`h-12 text-base ${TOQUE}`}
          >
            {isSubmitting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            {rotuloDoEnvio({
              previsaoConhecida: !previsaoIncerta && !consultandoPrevisao,
              cobrancaOnline:
                cobraOnline && previsao ? formatarReais(previsao.valorCentavos) : null,
              precoDoServico: formatMoney(service.price),
            })}
          </Button>
        </form>
      </>
    </div>
  );
}
