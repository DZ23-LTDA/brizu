import { logger } from "@/lib/infra/logger";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useMemo, useState, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "@/lib/aviso";
import { EsqueletoDeHorarios } from "./Esqueletos";
import { useServerFn } from "@tanstack/react-start";
import {
  precoVariaPorProfissional,
  servicoComValor,
  type PrecoPublico,
} from "@/lib/agenda/precos-publicos";
import { Service, Professional } from "@/integrations/supabase/types-helpers";
import { Slot } from "@/lib/slots";
import { ExemploDoRelogio } from "@/components/horario/outro-relogio";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { getPublicAvailability } from "@/lib/availability.functions";
import { NOTA_DE_LIMITE } from "@/lib/disponibilidade-estado";
import { hojeNoFuso } from "@/lib/comum/datetime";
import { lojaNaoAbre } from "@/lib/comum/data-do-rascunho";
import { GRADE_DE_HORARIOS, TOQUE, ENTRADA_DA_ETAPA } from "./passos";
import { porPeriodo } from "./periodos";
import { AvatarDoProfissional } from "./AvatarDoProfissional";
import { useFotosProprias } from "./use-fotos-proprias";
import { diasOferecidos, type HorariosAdiantados } from "./horarios-adiantados";

const semInscricao = () => () => {};

export function StepService({
  services,
  precos,
  professionalId = null,
  ocupado,
  onPick,
}: {
  services: Service[];
  precos: readonly PrecoPublico[];
  /** quem já foi escolhido (loja que pede o profissional primeiro) */
  professionalId?: string | null;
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
      <h1 className="titulo-tela">Escolha o serviço</h1>
      {services.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Este estabelecimento ainda não cadastrou serviços.
        </Card>
      ) : (
        <div className="grid gap-2" aria-busy={ocupado || undefined}>
          {services.map((s) => {
            const valor = servicoComValor(s, precos, professionalId);
            return (
              <button
                key={s.id}
                onClick={() => onPick(s)}
                disabled={!hidratado || ocupado}
                className={`text-left rounded-lg border border-border bg-card p-4 hover:border-primary transition disabled:cursor-progress ${TOQUE}`}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium">{s.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {valor.duracaoEmTexto}
                      {s.category ? `, ${s.category}` : ""}
                    </div>
                  </div>
                  <div className="text-right font-semibold">{valor.precoEmTexto}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function StepProfessional({
  shopId,
  professionals,
  service = null,
  precos = [],
  onPick,
}: {
  shopId: string;
  professionals: Professional[];
  /** com o serviço já escolhido, cada um mostra o próprio valor (quando eles diferem) */
  service?: Service | null;
  precos?: readonly PrecoPublico[];
  onPick: (p: Professional | null) => void;
}) {
  const fotos = useFotosProprias(shopId);
  const mostrarValor = service !== null && precoVariaPorProfissional(precos, service.id);
  const valorCom = (id: string) => {
    const { precoEmTexto, duracaoEmTexto } = servicoComValor(service!, precos, id);
    return `${precoEmTexto}, ${duracaoEmTexto}`;
  };
  return (
    <div className={`space-y-4 ${ENTRADA_DA_ETAPA}`}>
      <h1 className="titulo-tela">Escolha o profissional</h1>
      {professionals.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Nenhum profissional está habilitado para este serviço.
        </Card>
      ) : (
        <div className="grid gap-2">
          <button
            onClick={() => onPick(null)}
            className={`text-left rounded-lg border border-border bg-card p-4 hover:border-primary transition ${TOQUE}`}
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
              className={`text-left rounded-lg border border-border bg-card p-4 hover:border-primary transition flex items-center gap-3 ${TOQUE}`}
            >
              <AvatarDoProfissional profissional={p} fotos={fotos} />
              <div>
                <div className="font-medium">{p.name}</div>
                {p.specialty && <div className="text-xs text-muted-foreground">{p.specialty}</div>}
                {mostrarValor && <div className="text-sm">{valorCom(p.id)}</div>}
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
  datasAbertas = [],
  diasFechadosIncertos = false,
  tz,
}: {
  date: Date | null;
  /** Fuso da loja: os dias oferecidos começam no "hoje" dela. */
  tz: string;
  onPick: (date: Date) => void;
  /** Dias da semana (0 = domingo) em que a loja não abre: aparecem desabilitados. */
  diasFechados?: readonly number[];
  datasAbertas?: readonly string[];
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
  // a faixa rola sozinha até o dia escolhido, ao montar e ao trocar (PH-06): no celular o dia pode estar
  // fora da tela. Só na horizontal (block "nearest": a página não pula).
  const diaAtivo = useRef<HTMLButtonElement | null>(null);
  const chaveDoDia = date ? date.toDateString() : null;
  useEffect(() => {
    diaAtivo.current?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }, [chaveDoDia]);

  return (
    <div className={`space-y-4 ${ENTRADA_DA_ETAPA}`}>
      <h1 className="titulo-tela">Escolha a data</h1>
      {diasFechadosIncertos && (
        <p role="status" className="text-sm text-muted-foreground">
          Não conseguimos confirmar os dias em que a empresa fecha. Se o dia escolhido não tiver
          horários, escolha outro.
        </p>
      )}
      <div className="flex gap-2 overflow-x-auto pb-2 -mx-4 px-4">
        {days.map((d) => {
          const active = date && d.toDateString() === date.toDateString();
          const fechado = lojaNaoAbre(d, diasFechados, datasAbertas);
          // "date" é o dia de HOJE no conjunto; o dia ESCOLHIDO é o estado de seleção (aria-pressed)
          const ehHoje = format(d, "yyyy-MM-dd") === hojeDaLoja;
          return (
            <button
              key={d.toISOString()}
              type="button"
              ref={active ? diaAtivo : null}
              disabled={fechado}
              aria-current={ehHoje ? "date" : undefined}
              aria-pressed={!!active}
              aria-label={
                fechado
                  ? `${format(d, "EEE d", { locale: ptBR })} fechado, ${format(d, "d 'de' MMMM", { locale: ptBR })}`
                  : undefined
              }
              onClick={() => onPick(d)}
              className={[
                "flex-shrink-0 rounded-lg border px-4 py-3 text-center min-w-[64px]",
                fechado ? "" : TOQUE,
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

/** "2 livres, 1 ocupado": os riscados são os que têm a marca "ocupado". */
function contagemDoPeriodo(itens: Slot[]): string {
  const ocupados = itens.filter((s) => "ocupado" in s).length;
  const livres = itens.length - ocupados;
  const texto = livres === 0 ? "nenhum livre" : `${livres} ${livres === 1 ? "livre" : "livres"}`;
  return ocupados === 0
    ? texto
    : `${texto}, ${ocupados} ${ocupados === 1 ? "ocupado" : "ocupados"}`;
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
  onOutraData,
  onHorariosNaTela,
  tz,
  diasFechados = [],
  avisoDeVaga,
  datasAbertas = [],
}: {
  /** convite para ser avisado de vaga, mostrado só no dia sem horário */
  avisoDeVaga?: ReactNode;
  /** Leva para o próximo dia com horário, quando este não tem nenhum livre. */
  onOutraData?: (date: Date) => void;
  /** Avisa que a consulta do dia terminou (com ou sem horários): a banda ficou livre. */
  onHorariosNaTela?: () => void;
  tz: string;
  diasFechados?: readonly number[];
  datasAbertas?: readonly string[];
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
  const [limitado, setLimitado] = useState(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const fetchAvailability = useServerFn(getPublicAvailability);
  // num ref, para a troca do aviso não refazer a consulta
  const avisarHorariosNaTela = useRef(onHorariosNaTela);
  useEffect(() => {
    avisarHorariosNaTela.current = onHorariosNaTela;
  }, [onHorariosNaTela]);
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
      let barrado = false;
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
            if (res.notes?.includes(NOTA_DE_LIMITE)) barrado = true;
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
        setLimitado(barrado);
        setLoading(false);
        avisarHorariosNaTela.current?.();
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
      (d) => format(d, "yyyy-MM-dd") > escolhido && !lojaNaoAbre(d, diasFechados, datasAbertas),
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
          if (r.notes?.includes(NOTA_DE_LIMITE)) throw new Error(NOTA_DE_LIMITE);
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
      toast.error(
        e instanceof Error && e.message === NOTA_DE_LIMITE
          ? "Muitas consultas em pouco tempo. Aguarde alguns minutos."
          : "Não foi possível procurar agora. Tente de novo.",
      );
      setProcurando(false);
    }
  }

  const agendas = Object.values(slotsByProf);
  // dia lotado ou sem atendimento; falha não é agenda cheia
  const ofereceOutroDia =
    !!onOutraData && agendas.length > 0 && agendas.every((a) => a.slots.length === 0 && !a.failed);

  return (
    // mt-8: a data é o título da tela e o horário é a seção dela; sem o respiro os dois ficavam
    // colados (10 px) e do mesmo tamanho, sem dizer qual é o principal
    <div className={`mt-8 space-y-4 ${ENTRADA_DA_ETAPA}`}>
      <h2 data-titulo-da-etapa className="titulo-subsecao">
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
      {!loading && (
        <ExemploDoRelogio inicio={agendas.find((a) => a.slots[0])?.slots[0]?.start} fuso={tz} />
      )}

      {loading ? (
        <EsqueletoDeHorarios />
      ) : (
        <div className="space-y-4">
          {availabilityFailed && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 p-3"
            >
              <p className="text-sm font-medium">
                {limitado
                  ? "Muitas consultas em pouco tempo."
                  : "Não foi possível carregar todos os horários."}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {limitado
                  ? "Aguarde alguns minutos e tente novamente. Isso não quer dizer que a agenda está cheia."
                  : "Verifique sua conexão e tente novamente. Nenhum horário foi descartado como ocupado."}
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
                            {/* quem não vê a grade sabe o que há sem percorrer item a item */}
                            <span className="sr-only">: {contagemDoPeriodo(itens)}</span>
                          </div>
                          <div className={GRADE_DE_HORARIOS}>
                            {itens.map((s) =>
                              "ocupado" in s ? (
                                <span
                                  key={`${prof.id}-${s.iso}`}
                                  data-testid="horario-ocupado"
                                  className="flex min-h-11 items-center justify-center rounded-md border border-dashed border-border bg-muted/40 text-sm tabular-nums text-muted-foreground line-through"
                                >
                                  {s.label}
                                  <span className="sr-only">, ocupado</span>
                                </span>
                              ) : (
                                <button
                                  key={`${prof.id}-${s.iso}`}
                                  type="button"
                                  onClick={() => onPick(s, prof)}
                                  className={`min-h-11 rounded-md border border-border bg-card text-sm tabular-nums transition-colors hover:border-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-muted ${TOQUE}`}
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
          {ofereceOutroDia && avisoDeVaga}
        </div>
      )}
    </div>
  );
}

/** Nome, telefone e e-mail digitados, guardados só na memória da página (F16). */
export type DadosDigitados = {
  name: string;
  phone: string;
  email?: string;
  /** R61: o horário era para outra pessoa, e o nome dela */
  paraOutraPessoa?: boolean;
  atendidoNome?: string;
  /**
   * D1: vem do "Fazer novo agendamento": o contato é o da reserva anterior, e "para
   * quem" volta sem escolha, para a pessoa dizer de novo (o horário pode ser de outra).
   */
  perguntarParaQuem?: boolean;
};

/** Um envio em curso, visto por quem controla as etapas (TEC-23). */
export type EnvioEmCurso = {
  /** Acabou, ou a pessoa saiu da tela de dados. */
  terminar: () => void;
  /** O agendamento saiu depois de a pessoa já ter deixado a tela. */
  confirmadoForaDaTela: (pagamentoPendente?: { texto: string; url: string }) => void;
};
