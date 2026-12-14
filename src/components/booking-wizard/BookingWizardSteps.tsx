import { logger } from "@/lib/logger";
import type { BookingConfirmationData } from "./BookingConfirmation";
import { format, addDays, differenceInSeconds } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useMemo, useState, useEffect, useRef, useSyncExternalStore } from "react";
import { Loader2, Timer } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { Service, Professional, Shop } from "@/integrations/supabase/types-helpers";
import { supabase } from "@/integrations/supabase/client";
import { Slot } from "@/lib/slots";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { getBarberAvatar, handleBarberAvatarError } from "@/lib/default-images";
import { formatMoney, formatPhone, normalizePhone } from "@/lib/format";
import { getPublicAvailability } from "@/lib/availability.functions";
import { holdSlot, releaseHold } from "@/lib/slot-holds";
import { devolverHold } from "@/components/booking-wizard/devolver-hold";
import { bookingClientSchema, type BookingClientInput } from "@/lib/validation";
import { keyForBookingAttempt, type BookingAttempt } from "@/lib/booking-idempotency";
import { esquecerDadosLembrados, lembrarDados, lerDadosLembrados } from "@/lib/dados-lembrados";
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
} from "@/lib/pagamento-agendamento";

import { DEFAULT_TZ, formatQuando, hojeNoFuso } from "@/lib/datetime";
import { Row } from "./BookingProgress";
import { porPeriodo } from "./periodos";
import { criarTentativa } from "./tentativa";
import { diasOferecidos, type HorariosAdiantados } from "./horarios-adiantados";

const semInscricao = () => () => {};

export function StepService({
  services,
  ocupado,
  onPick,
}: {
  services: Service[];
  ocupado?: boolean;
  onPick: (s: Service) => void;
}) {
  // a lista já vem no HTML do servidor: antes da hidratação o toque não faria nada
  // (montada já no navegador, sem hidratação, sai ligada no primeiro quadro)
  const hidratado = useSyncExternalStore(
    semInscricao,
    () => true,
    () => false,
  );
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Escolha o serviço</h1>
      {services.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Este estabelecimento ainda não cadastrou serviços.
        </Card>
      ) : (
        <div className="grid gap-2" aria-busy={ocupado || undefined}>
          {services.map((s) => (
            <button
              key={s.id}
              onClick={() => onPick(s)}
              disabled={!hidratado || ocupado}
              className="text-left rounded-lg border border-border bg-card p-4 hover:border-primary transition disabled:cursor-progress"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium">{s.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {s.duration_minutes} min{s.category ? `, ${s.category}` : ""}
                  </div>
                </div>
                <div className="font-semibold">{formatMoney(s.price)}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function StepProfessional({
  professionals,
  onPick,
}: {
  professionals: Professional[];
  onPick: (p: Professional | null) => void;
}) {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Escolha o profissional</h1>
      {professionals.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Nenhum profissional está habilitado para este serviço.
        </Card>
      ) : (
        <div className="grid gap-2">
          <button
            onClick={() => onPick(null)}
            className="text-left rounded-lg border border-border bg-card p-4 hover:border-primary transition"
          >
            <div className="font-medium">Sem preferência</div>
            <div className="text-xs text-muted-foreground">
              Mostra horários de todos os profissionais
            </div>
          </button>
          {professionals.map((p) => (
            <button
              key={p.id}
              onClick={() => onPick(p)}
              className="text-left rounded-lg border border-border bg-card p-4 hover:border-primary transition flex items-center gap-3"
            >
              <div className="h-10 w-10 rounded-full bg-muted overflow-hidden flex items-center justify-center text-sm text-muted-foreground">
                <ResponsiveImage
                  src={getBarberAvatar(p)}
                  alt={p.name}
                  width={40}
                  height={40}
                  onError={handleBarberAvatarError}
                  className="h-full w-full object-cover"
                />
              </div>
              <div>
                <div className="font-medium">{p.name}</div>
                {p.specialty && <div className="text-xs text-muted-foreground">{p.specialty}</div>}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function StepDate({
  date,
  onPick,
  diasFechados = [],
  diasFechadosIncertos = false,
  tz = DEFAULT_TZ,
}: {
  date: Date | null;
  /** Fuso da loja: os dias oferecidos começam no "hoje" dela. */
  tz?: string;
  onPick: (date: Date) => void;
  /** Dias da semana (0 = domingo) em que a loja não abre: aparecem desabilitados. */
  diasFechados?: readonly number[];
  /** Não deu para confirmar os dias fechados: todos aparecem, com um aviso. */
  diasFechadosIncertos?: boolean;
}) {
  // dias a partir de HOJE no fuso da loja, não do navegador (TEC-15). O dia é
  // reavaliado a cada minuto: com o assistente aberto na virada da meia-noite
  // da loja, a lista avança sozinha (não oferece um dia que já passou).
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setAgora(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const hojeDaLoja = format(hojeNoFuso(tz, new Date(agora)), "yyyy-MM-dd");
  const days = useMemo(() => diasOferecidos(hojeDaLoja), [hojeDaLoja]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Escolha a data</h1>
      {diasFechadosIncertos && (
        <p role="status" className="text-sm text-muted-foreground">
          Não conseguimos confirmar os dias em que a empresa fecha. Se o dia escolhido não tiver
          horários, escolha outro.
        </p>
      )}
      <div className="flex gap-2 overflow-x-auto pb-2 -mx-4 px-4">
        {days.map((d) => {
          const active = date && d.toDateString() === date.toDateString();
          const fechado = diasFechados.includes(d.getDay());
          return (
            <button
              key={d.toISOString()}
              type="button"
              disabled={fechado}
              aria-label={
                fechado ? `${format(d, "EEEE, d 'de' MMMM", { locale: ptBR })}: fechado` : undefined
              }
              onClick={() => onPick(d)}
              className={[
                "flex-shrink-0 rounded-lg border px-4 py-3 text-center min-w-[64px]",
                fechado
                  ? "cursor-not-allowed border-dashed border-border bg-muted/40 text-muted-foreground"
                  : active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-card hover:border-primary/50",
              ].join(" ")}
            >
              <div className="text-xs">{format(d, "EEE", { locale: ptBR })}</div>
              <div className="text-lg font-semibold">{format(d, "d")}</div>
              <div className="text-xs">
                {fechado ? "fechado" : format(d, "MMM", { locale: ptBR })}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export type RespostaDeHorarios = Awaited<ReturnType<typeof getPublicAvailability>>;

export function StepTime({
  service,
  professional,
  professionals,
  date,
  onPick,
  onTrocarData,
  horarioOcupado = false,
  adiantados,
}: {
  adiantados?: HorariosAdiantados<RespostaDeHorarios>;
  service: Service;
  professional: Professional | null;
  professionals: Professional[];
  date: Date;
  onPick: (slot: Slot, professional?: Professional) => void;
  /** Volta para a etapa da data (proposta Hallmark, item 17a). */
  onTrocarData?: () => void;
  /** F16: voltou para cá porque o horário escolhido foi ocupado ao confirmar. */
  horarioOcupado?: boolean;
}) {
  const [slotsByProf, setSlotsByProf] = useState<
    Record<string, { prof: Professional; slots: Slot[]; failed?: boolean }>
  >({});
  const [loading, setLoading] = useState(false);
  const [availabilityFailed, setAvailabilityFailed] = useState(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const fetchAvailability = useServerFn(getPublicAvailability);
  // o botão "Finalizar" some ao voltar para cá: o foco vai para o aviso, para o
  // leitor de tela e o teclado saberem por que a pessoa voltou
  const avisoRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (horarioOcupado) avisoRef.current?.focus();
  }, [horarioOcupado]);

  useEffect(() => {
    if (!date) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setAvailabilityFailed(false);
      const dateISO = format(date, "yyyy-MM-dd");
      const profs = professional ? [professional] : professionals;
      const result: Record<string, { prof: Professional; slots: Slot[]; failed?: boolean }> = {};
      let requestFailed = false;
      await Promise.all(
        profs.map(async (p) => {
          try {
            const pedido = {
              shopId: service.shop_id,
              dateISO,
              professionalId: p.id,
              serviceId: service.id,
              durationMinutes: service.duration_minutes,
            };
            const consultar = () => fetchAvailability({ data: pedido });
            // pedido adiantado na tela da data; se ele falhou, consulta de novo
            // Reaproveita a resposta adiantada que o servidor marcou como verdadeira
            // (com horários, ou dia sem horário de fato). Falha, sem marca ou rejeitada
            // não diz nada: consulta de novo, com o carregando na tela.
            const adiantada = await adiantados?.consumir(pedido);
            const res =
              adiantada &&
              (adiantada.estado === "com_horarios" || adiantada.estado === "sem_horarios")
                ? adiantada
                : await consultar();
            // Falha fechada: só vale o que o servidor marcou como verdadeiro (ou tem horários).
            // Vazio por erro, ou sem marca (servidor antigo), não é "agenda cheia": falha,
            // com nova tentativa.
            const verdadeira =
              res.estado === "com_horarios" ||
              res.estado === "sem_horarios" ||
              (res.estado === undefined && (res.slots?.length ?? 0) > 0);
            if (!verdadeira) throw new Error("availability_failed");
            result[p.id] = {
              prof: p,
              slots: (res.slots ?? []).map((s) => ({
                start: new Date(s.starts_at),
                end: new Date(s.ends_at),
                iso: s.starts_at,
                label: s.label,
              })),
            };
          } catch (e) {
            logger.error("[agendar] availability failed", e);
            requestFailed = true;
            result[p.id] = { prof: p, slots: [], failed: true };
          }
        }),
      );
      if (!cancelled) {
        setSlotsByProf(result);
        setAvailabilityFailed(requestFailed);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [date, professional, professionals, service, fetchAvailability, retryAttempt, adiantados]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Escolha o horário</h1>
      {horarioOcupado && (
        <div
          ref={avisoRef}
          // Sem role="alert" nem aria-live: a etapa monta de novo JUNTO com o
          // aviso, e região viva presente na montagem não é anunciada; quem faz
          // o leitor de tela ler é o foco (os dois juntos repetiam o anúncio).
          tabIndex={-1}
          data-testid="aviso-horario-ocupado"
          className="rounded-md border border-status-aviso/30 bg-status-aviso-bg p-3 text-status-aviso-fg outline-none focus:ring-2 focus:ring-ring"
        >
          {/* neutro: o conflito pode ser outra reserva ou a agenda do profissional */}
          <p className="text-sm font-medium">
            O horário que você escolheu deixou de estar livre enquanto você confirmava.
          </p>
          <p className="mt-1 text-xs">
            Nada foi agendado. Escolha outro horário abaixo; seus dados continuam preenchidos.
          </p>
        </div>
      )}
      {/* a data escolhida fica no topo, com o atalho para trocá-la (item 17a) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium first-letter:uppercase">
          {format(date, "EEEE, d 'de' MMMM", { locale: ptBR })}
        </p>
        {onTrocarData && (
          <Button type="button" variant="outline" size="sm" onClick={onTrocarData}>
            Trocar data
          </Button>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center p-8">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="space-y-4">
          {availabilityFailed && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 p-3"
            >
              <p className="text-sm font-medium">Não foi possível carregar todos os horários.</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Verifique sua conexão e tente novamente. Nenhum horário foi descartado como ocupado.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => setRetryAttempt((attempt) => attempt + 1)}
              >
                Tentar novamente
              </Button>
            </div>
          )}
          {Object.values(slotsByProf).map(({ prof, slots, failed }) => (
            <div key={prof.id}>
              {!professional && <div className="text-sm font-medium mb-2">{prof.name}</div>}
              {failed ? (
                <div className="text-xs text-muted-foreground">
                  Horários indisponíveis no momento.
                </div>
              ) : slots.length === 0 ? (
                <div className="text-xs text-muted-foreground">Sem horários livres neste dia.</div>
              ) : (
                // grade por período (item 17a, a assinatura da página pública)
                <div className="space-y-3">
                  {porPeriodo(slots).map(({ periodo, itens }) => (
                    <div key={periodo}>
                      <div className="mb-1.5 text-xs font-medium text-muted-foreground">
                        {periodo}
                      </div>
                      <div className="grid grid-cols-4 gap-2">
                        {itens.map((s) => (
                          <button
                            key={`${prof.id}-${s.iso}`}
                            type="button"
                            onClick={() => onPick(s, prof)}
                            className="rounded-md border border-border bg-card py-2 text-sm tabular-nums transition-colors hover:border-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-muted"
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function StepSummary({
  shop,
  service,
  professional,
  slot,
  holdId,
  holdExpiresAt,
  authResolved,
  canHold,
  onHoldCreated,
  onHoldExpired,
  onContinue,
}: {
  shop: Shop;
  service: Service;
  professional: Professional;
  slot: Slot;
  holdId: string | null;
  holdExpiresAt: string | null;
  authResolved: boolean;
  canHold: boolean;
  onHoldCreated: (id: string, exp: string) => void;
  onHoldExpired: () => void;
  onContinue: () => void;
}) {
  const [holding, setHolding] = useState(!authResolved || (canHold && !holdId));
  const [timeLeft, setTimeLeft] = useState<number | null>(null);

  useEffect(() => {
    if (!authResolved) {
      setHolding(true);
      return;
    }
    // O visitante ainda não autenticado segue para o login. O hold é criado
    // somente para usuários autenticados, como exige a RPC protegida.
    if (!canHold) {
      setHolding(false);
      return;
    }
    if (!holdId) {
      let cancelled = false;
      (async () => {
        setHolding(true);
        const res = await holdSlot({
          shopId: shop.id,
          professionalId: professional.id,
          serviceId: service.id,
          startsAt: slot.start.toISOString(),
          endsAt: slot.end.toISOString(),
          ttlSeconds: 300,
        });
        if (cancelled) {
          // hold criado depois de sair da tela: mesmas tentativas do resto do fluxo
          if (res.holdId) {
            const id = res.holdId;
            void devolverHold(id, releaseHold).then((ok) => {
              if (!ok)
                logger.warn("[agendar] hold tardio não devolvido; ele expira sozinho", {
                  holdId: id,
                });
            });
          }
          return;
        }
        if (res.ok && res.holdId && res.expiresAt) {
          onHoldCreated(res.holdId, res.expiresAt);
        } else {
          toast.error(res.error || "Este horário não está mais disponível.");
          onHoldExpired();
        }
        setHolding(false);
      })();
      return () => {
        cancelled = true;
      };
    }
  }, [
    authResolved,
    canHold,
    holdId,
    shop.id,
    professional.id,
    service.id,
    slot,
    onHoldCreated,
    onHoldExpired,
  ]);

  useEffect(() => {
    if (!holdExpiresAt) return;
    const interval = setInterval(() => {
      const diff = differenceInSeconds(new Date(holdExpiresAt), new Date());
      if (diff <= 0) {
        clearInterval(interval);
        onHoldExpired();
      } else {
        setTimeLeft(diff);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [holdExpiresAt, onHoldExpired]);

  const formatTimeLeft = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Resumo do agendamento</h1>
      <Card className="space-y-2 p-4 text-sm">
        <Row label="Estabelecimento" value={shop.name} />
        <Row label="Serviço" value={service.name} />
        <Row label="Profissional" value={professional.name} />
        <Row label="Quando" value={formatQuando(slot.start, shop.timezone || DEFAULT_TZ)} />
        <Row label="Valor" value={formatMoney(service.price)} />
      </Card>

      {holdId && timeLeft !== null && (
        <div className="flex items-center justify-center gap-2 py-2 px-4 rounded-lg bg-gold/10 border border-gold/20 text-gold-ink text-xs font-medium animate-pulse">
          <Timer className="h-3.5 w-3.5" />
          <span>Horário reservado por {formatTimeLeft(timeLeft)}</span>
        </div>
      )}

      <Button className="w-full" onClick={onContinue} disabled={holding || (canHold && !holdId)}>
        {holding ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin mr-2" />
            Reservando horário...
          </>
        ) : (
          "Continuar para confirmação"
        )}
      </Button>
    </div>
  );
}

/** Nome, telefone e e-mail digitados, guardados só na memória da página (F16). */
export type DadosDigitados = { name: string; phone: string; email?: string };

/** Um envio em curso, visto por quem controla as etapas (TEC-23). */
export type EnvioEmCurso = {
  /** Acabou, ou a pessoa saiu da tela de dados. */
  terminar: () => void;
  /** O agendamento saiu depois de a pessoa já ter deixado a tela. */
  confirmadoForaDaTela: (pagamentoPendente?: { texto: string; url: string }) => void;
};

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
        onBooked(agendado);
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

      onBooked({
        when: formatQuando(slot.start, shop.timezone || DEFAULT_TZ),
        serviceName: service.name,
        profName: professional.name,
        price: service.price,
        paymentMethod: values.paymentMethod,
        paymentStatus: "PENDING",
      });
    } catch (err) {
      captchaRef.current?.reset();
      if (naTela()) toast.error(err instanceof Error ? err.message : "Erro ao agendar");
    } finally {
      controle?.terminar();
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Seus dados</h1>
      <>
        <Card className="p-4 text-sm text-muted-foreground">
          <div>
            <span className="text-foreground font-medium">{service.name}</span>,{" "}
            {formatMoney(service.price)}
          </div>
          <div>
            {professional.name}, {formatQuando(slot.start, shop.timezone || DEFAULT_TZ)}
          </div>
        </Card>
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {isSubmitting ? "Confirmando agendamento…" : ""}
        </p>
        <form onSubmit={handleSubmit(onSubmit)} className="grid gap-4" aria-busy={isSubmitting}>
          <div className="grid gap-1.5">
            <Label htmlFor="name">Nome</Label>
            <Input id="name" {...register("name")} placeholder="Seu nome" />
            {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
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
            />
            {errors.phone && <p className="text-xs text-destructive">{errors.phone.message}</p>}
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
            <Label>Forma de Pagamento</Label>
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
              <p className="text-xs text-muted-foreground" aria-live="polite">
                Verificando a forma de pagamento…
              </p>
            ) : previsaoIncerta ? (
              <p className="text-xs text-muted-foreground">
                Se esta loja cobrar online, você verá a página de pagamento logo depois de agendar.
              </p>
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

          <TurnstileWidget
            ref={captchaRef}
            acao="agendar"
            onToken={setCaptcha}
            onAtivo={setCaptchaAtivo}
          />
          <Button
            type="submit"
            disabled={isSubmitting || consultandoPrevisao}
            className="h-12 text-base"
          >
            {isSubmitting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            {cobraOnline ? "Agendar e pagar" : "Finalizar Agendamento"}
          </Button>
        </form>
      </>
    </div>
  );
}
