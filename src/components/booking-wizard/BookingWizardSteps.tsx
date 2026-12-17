import { logger } from "@/lib/infra/logger";
import { format, differenceInSeconds } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useMemo, useState, useEffect, useRef, useSyncExternalStore } from "react";
import { Loader2, Timer } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { Service, Professional, Shop } from "@/integrations/supabase/types-helpers";
import { Slot } from "@/lib/slots";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { getBarberAvatar, handleBarberAvatarError } from "@/lib/conteudo/default-images";
import { formatMoney } from "@/lib/format";
import { getPublicAvailability } from "@/lib/availability.functions";
import { holdSlot, releaseHold } from "@/lib/slot-holds";
import { devolverHold } from "@/components/booking-wizard/devolver-hold";
import { DEFAULT_TZ, formatQuando, hojeNoFuso } from "@/lib/datetime";
import { Row } from "./BookingProgress";
import { ENTRADA_DA_ETAPA } from "./passos";
import { porPeriodo } from "./periodos";
import { diasOferecidos, type HorariosAdiantados } from "./horarios-adiantados";
import { mensagemDeErroParaTela } from "@/lib/mensagem-de-erro";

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

/** "Ana Maria Souza" vira "AS"; um nome só vira uma letra. */
function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  const letras = [partes[0], partes.length > 1 ? partes[partes.length - 1] : undefined]
    .map((p) => (p ? Array.from(p)[0] : ""))
    .join("");
  return letras.toLocaleUpperCase("pt-BR");
}

export function StepProfessional({
  professionals,
  onPick,
}: {
  professionals: Professional[];
  onPick: (p: Professional | null) => void;
}) {
  return (
    <div className={`space-y-4 ${ENTRADA_DA_ETAPA}`}>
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
              {p.photo_url ? (
                <div className="h-10 w-10 shrink-0 rounded-full bg-muted overflow-hidden flex items-center justify-center text-sm text-muted-foreground">
                  <ResponsiveImage
                    src={getBarberAvatar(p)}
                    alt={p.name}
                    width={40}
                    height={40}
                    onError={handleBarberAvatarError}
                    className="h-full w-full object-cover"
                  />
                </div>
              ) : (
                <div
                  aria-hidden="true"
                  data-testid="monograma"
                  className="h-10 w-10 shrink-0 rounded-full border border-primary/30 bg-primary/10 flex items-center justify-center text-sm font-semibold text-primary"
                >
                  {iniciais(p.name)}
                </div>
              )}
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
    <div className={`space-y-4 ${ENTRADA_DA_ETAPA}`}>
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

/** Teto de um clique em "Ver o próximo dia com horário" (14 dias, poucos profissionais). */
const MAXIMO_DE_PEDIDOS_DA_BUSCA = 42;

type AgendaDoDia = {
  prof: Professional;
  slots: Slot[];
  tomados?: Slot[];
  failed?: boolean;
  ausente?: boolean;
};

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
  onOutraData,
  tz = DEFAULT_TZ,
  diasFechados = [],
}: {
  /** Leva para o próximo dia com horário, quando o profissional não atende. */
  onOutraData?: (date: Date) => void;
  tz?: string;
  diasFechados?: readonly number[];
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
  const [slotsByProf, setSlotsByProf] = useState<Record<string, AgendaDoDia>>({});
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
      const result: Record<string, AgendaDoDia> = {};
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
              ausente: (("ausentes" in res && res.ausentes) || []).includes(p.id),
              slots: (res.slots ?? []).map((s) => ({
                start: new Date(s.starts_at),
                end: new Date(s.ends_at),
                iso: s.starts_at,
                label: s.label,
              })),
              tomados: (("ocupados" in res && res.ocupados) || [])
                .filter((s) => s.professional_id === p.id)
                .map((s) => ({
                  start: new Date(s.starts_at),
                  end: new Date(s.starts_at),
                  iso: s.starts_at,
                  label: s.label,
                  ocupado: true,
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

  // a busca pelo próximo dia é abandonada se a tela mudar de dia, pessoa ou serviço
  const buscaRef = useRef(0);
  const [procurando, setProcurando] = useState(false);
  // "parcial": o teto de pedidos acabou antes dos dias; não dá para afirmar que não há
  const [semProximo, setSemProximo] = useState<"nenhum" | "parcial" | null>(null);
  useEffect(() => {
    setProcurando(false);
    setSemProximo(null);
    return () => {
      buscaRef.current += 1;
    };
  }, [date, professional, service]);

  async function procurarProximoDia() {
    const busca = ++buscaRef.current;
    setProcurando(true);
    setSemProximo(null);
    const escolhido = format(date, "yyyy-MM-dd");
    const dias = diasOferecidos(format(hojeNoFuso(tz), "yyyy-MM-dd")).filter(
      (d) => format(d, "yyyy-MM-dd") > escolhido && !diasFechados.includes(d.getDay()),
    );
    const profs = professional ? [professional] : professionals;
    let pedidos = 0;
    try {
      for (const d of dias) {
        let falhou = false;
        // um por vez, parando no primeiro que tiver horário: menos pedidos ao servidor
        for (const p of profs) {
          if (pedidos >= MAXIMO_DE_PEDIDOS_DA_BUSCA) {
            setSemProximo("parcial");
            setProcurando(false);
            return;
          }
          pedidos += 1;
          const r = await fetchAvailability({
            data: {
              shopId: service.shop_id,
              dateISO: format(d, "yyyy-MM-dd"),
              professionalId: p.id,
              serviceId: service.id,
              durationMinutes: service.duration_minutes,
            },
          });
          if (busca !== buscaRef.current) return;
          if ((r.slots?.length ?? 0) > 0) {
            onOutraData?.(d);
            return;
          }
          if (r.estado === "falha") falhou = true;
        }
        // dia não confirmado não é dia sem horário: não pula por cima dele
        if (falhou) throw new Error("availability_failed");
      }
      setSemProximo("nenhum");
      setProcurando(false);
    } catch (e) {
      if (busca !== buscaRef.current) return;
      logger.error("[agendar] próximo dia não encontrado", e);
      toast.error("Não foi possível procurar agora. Tente de novo.");
      setProcurando(false);
    }
  }

  const agendas = Object.values(slotsByProf);
  const ofereceOutroDia =
    !!onOutraData &&
    agendas.some((a) => a.ausente) &&
    agendas.every((a) => a.slots.length === 0 && !a.failed);

  return (
    <div className={`space-y-4 ${ENTRADA_DA_ETAPA}`}>
      <h2 data-titulo-da-etapa className="text-2xl font-bold">
        Escolha o horário
      </h2>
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
          {agendas.map(({ prof, slots, tomados = [], failed, ausente }) => (
            <div key={prof.id}>
              {!professional && <div className="text-sm font-medium mb-2">{prof.name}</div>}
              {failed ? (
                <div className="text-xs text-muted-foreground">
                  Horários indisponíveis no momento.
                </div>
              ) : ausente ? (
                <p className="text-sm text-muted-foreground">{prof.name} não atende neste dia.</p>
              ) : (
                <>
                  {slots.length === 0 && (
                    <div className="text-xs text-muted-foreground">
                      Sem horários livres neste dia.
                    </div>
                  )}
                  {
                    // grade por período (item 17a, a assinatura da página pública)
                    <div className="space-y-3">
                      {porPeriodo(
                        [...slots, ...tomados].sort(
                          (a, b) => a.start.getTime() - b.start.getTime(),
                        ),
                      ).map(({ periodo, itens }) => (
                        <div key={periodo}>
                          <div className="mb-1.5 text-xs font-medium text-muted-foreground">
                            {periodo}
                          </div>
                          <div className="grid grid-cols-4 gap-2">
                            {itens.map((s) =>
                              "ocupado" in s ? (
                                <span
                                  key={`${prof.id}-${s.iso}`}
                                  data-testid="horario-ocupado"
                                  className="rounded-md border border-dashed border-border bg-muted/40 py-2 text-center text-sm tabular-nums text-muted-foreground line-through"
                                >
                                  {s.label}
                                  <span className="sr-only">, ocupado</span>
                                </span>
                              ) : (
                                <button
                                  key={`${prof.id}-${s.iso}`}
                                  type="button"
                                  onClick={() => onPick(s, prof)}
                                  className="rounded-md border border-border bg-card py-2 text-sm tabular-nums transition-colors hover:border-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-muted"
                                >
                                  {s.label}
                                </button>
                              ),
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  }
                </>
              )}
            </div>
          ))}
          {ofereceOutroDia &&
            (semProximo ? (
              <p role="status" className="text-sm text-muted-foreground">
                {semProximo === "nenhum"
                  ? "Sem horários nos próximos dias. Fale direto com a empresa."
                  : "Não deu para olhar todos os dias. Escolha outra data na lista."}
              </p>
            ) : (
              <Button
                type="button"
                variant="outline"
                disabled={procurando}
                onClick={() => void procurarProximoDia()}
              >
                {procurando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Ver o próximo dia com horário
              </Button>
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
          toast.error(
            mensagemDeErroParaTela(res.error, "Este horário não está mais disponível.", {
              publico: true,
            }),
          );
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
    <div className={`space-y-4 ${ENTRADA_DA_ETAPA}`}>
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
