import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  Loader2,
  TrendingUp,
  Users,
  Calendar,
  Star,
  DollarSign,
  AlertTriangle,
  Sparkles,
  Trophy,
  Activity,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  contarEventos,
  lerAtendimentosDoCrescimento,
  lerNotasDoPeriodo,
} from "@/lib/loja/leituras-do-crescimento";
import { Card } from "@/components/ui/card";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { useActiveShop } from "@/hooks/use-active-shop";
import {
  diaDaSemana,
  diaNaLoja,
  hojeNaLoja,
  horaNaLoja,
  instanteNaLoja,
  somarDias,
  relogioDaLoja,
} from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import {
  especiaisDoBanco,
  linhaDoDia,
  type DiaEspecial,
  type LinhaExpediente,
} from "@/lib/agenda/motor/tempo-da-loja";

export const Route = createFileRoute("/_authenticated/admin/growth")({
  head: () => ({
    meta: [{ title: "Consultor de crescimento | Brizu" }, { name: "robots", content: "noindex" }],
  }),
  component: GrowthAdvisorPage,
});

type Appt = {
  id: string;
  status: string;
  price: number | null;
  starts_at: string;
  ends_at: string | null;
  professional_id: string | null;
  service_id: string | null;
  client_id: string | null;
};

type BusinessHourRow = {
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  closed: boolean;
  break_start: string | null;
  break_end: string | null;
};

type Insight = { tone: "good" | "warn" | "info"; text: string };

// Fundo e cor do texto juntos: o selo somava text-white a tudo, e branco sobre
// o verde de sucesso a 70% dava 3,11:1. "Excelente" usa o par claro de sucesso.
function classify(score: number) {
  if (score >= 90) return { label: "Elite", color: "bg-status-sucesso text-white" };
  if (score >= 75)
    return { label: "Excelente", color: "bg-status-sucesso-bg text-status-sucesso-fg" };
  if (score >= 60) return { label: "Bom", color: "bg-status-info text-white" };
  if (score >= 40) return { label: "Atenção", color: "bg-status-aviso text-white" };
  return { label: "Crítico", color: "bg-status-erro text-white" };
}

const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** Janelas usadas na página — declaradas aqui para o texto da UI não divergir da query. */
const WINDOW_HISTORY_DAYS = 60; // agendamentos e avaliações carregados
const WINDOW_KPI_DAYS = 30; // receita, ocupação, atendimentos, conversão
const AT_RISK_DAYS = 45; // sem visita há mais de N dias
/**
 * Premissa do "potencial estimado": fração dos horários vagos que se assume
 * preenchível. É um chute de negócio, NÃO uma previsão do sistema — por isso
 * aparece na tela junto do número.
 */
const CAPTURABLE_IDLE_SHARE = 0.15;
/** Faturamento mensal de referência usado como teto do componente de receita do índice. */
const REVENUE_SCORE_TARGET = 5000;
/** Fallback quando a loja não tem business_hours cadastrado (mesma regra de availability.server.ts). */
const FALLBACK_OPEN_HOURS = { startHour: 9, endHour: 19, weekdays: [1, 2, 3, 4, 5, 6] };

/** "09:00:00" | "09:00" -> minutos desde a meia-noite. Aceita 00:00 como fechamento à meia-noite. */
function toMinutes(value: string | null | undefined, isClosing = false): number | null {
  if (!value) return null;
  const [h, m] = value.split(":").map(Number);
  if (Number.isNaN(h)) return null;
  const total = h * 60 + (Number.isNaN(m) ? 0 : m);
  if (isClosing && total === 0) return 24 * 60; // fecha à meia-noite
  return total;
}

/** Minutos abertos na linha de um dia, já descontando o intervalo cadastrado. */
function openMinutesOf(row: LinhaExpediente): number {
  if (row.closed) return 0;
  const opens = toMinutes(row.opens_at);
  const closes = toMinutes(row.closes_at, true);
  if (opens === null || closes === null || closes <= opens) return 0;
  let minutes = closes - opens;
  const bStart = toMinutes(row.break_start);
  const bEnd = toMinutes(row.break_end);
  if (bStart !== null && bEnd !== null && bEnd > bStart) {
    minutes -= Math.min(minutes, bEnd - bStart);
  }
  return Math.max(0, minutes);
}

function GrowthAdvisorPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const fuso = relogioDaLoja(shop);
  const [loading, setLoading] = useState(true);
  const [appts, setAppts] = useState<Appt[]>([]);
  const [services, setServices] = useState<{ id: string; name: string }[]>([]);
  const [pros, setPros] = useState<{ id: string; name: string; active: boolean }[]>([]);
  const [reviews, setReviews] = useState<{ rating: number }[]>([]);
  const [eventos, setEventos] = useState({ views: 0, bookings: 0, waClicks: 0 });
  const [hours, setHours] = useState<BusinessHourRow[]>([]);
  const [especiais, setEspeciais] = useState<DiaEspecial[]>([]);
  // feriado e folga geral: bloqueios da loja inteira
  const [fechamentos, setFechamentos] = useState<Array<{ starts_at: string; ends_at: string }>>([]);
  // loja de onde vieram os números: na troca, os da anterior não aparecem na nova
  const [lojaDosDados, setLojaDosDados] = useState<string | null>(null);
  // alguma leitura falhou: os números abaixo podem estar incompletos (não é "loja sem dados")
  const [leituraIncompleta, setLeituraIncompleta] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    if (!shop?.id) return;
    let cancelado = false;
    setLoading(true);
    const sinceHistory = new Date(Date.now() - WINDOW_HISTORY_DAYS * 86400000).toISOString();
    const sinceKpi = new Date(Date.now() - WINDOW_KPI_DAYS * 86400000).toISOString();
    (async () => {
      // falha de rede/timeout: a tela abre com o que vier (vazio), nunca spinner eterno
      let falhas = 0;
      const vazio = { data: null };
      const ler = <T,>(q: PromiseLike<T>) =>
        Promise.resolve(q)
          .then((r) => {
            if ((r as { error?: unknown }).error) falhas++;
            return r;
          })
          .catch(() => {
            falhas++;
            return vazio as unknown as T;
          });
      // leitura que falha (inclusive uma página no meio) conta como incompleta: nunca soma cortada
      const completa = async <T,>(leitura: () => Promise<T>, vazioDe: T): Promise<T> => {
        try {
          return await leitura();
        } catch {
          falhas++;
          return vazioDe;
        }
      };
      const hoje = hojeNaLoja(new Date(), fuso);
      const [a, s, p, r, views, bookings, waClicks, bh, es, bl] = await Promise.all([
        completa(() => lerAtendimentosDoCrescimento(shop.id, sinceHistory), [] as Appt[]),
        ler(supabase.from("services").select("id,name").eq("shop_id", shop.id)),
        ler(supabase.from("professionals").select("id,name,active").eq("shop_id", shop.id)),
        completa(() => lerNotasDoPeriodo(shop.id, sinceHistory), [] as { rating: number }[]),
        // contagens no banco (event_type, não event: ver marketplace.tsx), nunca o tamanho de uma lista cortada
        completa(() => contarEventos(shop.id, sinceKpi, "shop_view"), 0),
        completa(() => contarEventos(shop.id, sinceKpi, "booking_completed"), 0),
        completa(() => contarEventos(shop.id, sinceKpi, "whatsapp_click"), 0),
        // Horário de funcionamento real: base da capacidade (nada de "10h/dia" fixo).
        ler(
          supabase
            .from("business_hours")
            .select("weekday,opens_at,closes_at,closed,break_start,break_end")
            .eq("shop_id", shop.id),
        ),
        // as datas do período com horário próprio, que substituem o da semana na capacidade
        ler(
          (async () =>
            supabase.rpc("brizu_dias_especiais", {
              _shop_id: shop.id,
              _de: somarDias(hoje, 1 - WINDOW_KPI_DAYS),
              _ate: hoje,
            }))(),
        ),
        ler(
          supabase
            .from("barber_schedule_blocks")
            .select("starts_at,ends_at")
            .eq("shop_id", shop.id)
            .is("professional_id", null)
            .gte("ends_at", sinceKpi),
        ),
      ]);
      if (cancelado) return;
      setEspeciais(
        especiaisDoBanco((es.data ?? []) as unknown as Parameters<typeof especiaisDoBanco>[0]),
      );
      setAppts(a);
      setServices((s.data as { id: string; name: string }[]) ?? []);
      setPros((p.data as { id: string; name: string; active: boolean }[]) ?? []);
      setReviews(r);
      setEventos({ views, bookings, waClicks });
      setHours((bh.data as BusinessHourRow[]) ?? []);
      setFechamentos((bl.data as Array<{ starts_at: string; ends_at: string }>) ?? []);
      setLeituraIncompleta(falhas > 0);
      setLojaDosDados(shop.id);
      setLoading(false);
    })();
    return () => {
      cancelado = true;
    };
  }, [shop?.id, fuso, tentativa]);

  const kpis = useMemo(() => {
    const now = Date.now();
    const last30 = appts.filter(
      (x) => new Date(x.starts_at).getTime() >= now - WINDOW_KPI_DAYS * 86400000,
    );
    const completed30 = last30.filter((x) => x.status === "completed" || x.status === "concluded");
    const revenue30 = completed30.reduce((s, x) => s + Number(x.price || 0), 0);

    /*
     * CAPACIDADE — derivada de dado real, não de "10h/dia".
     * Percorre os últimos 30 dias de calendário, soma os minutos abertos do
     * weekday correspondente (business_hours, já sem o intervalo) e multiplica
     * pelo número de profissionais ativos. Se a loja não tiver business_hours
     * cadastrado, cai no mesmo fallback do motor de disponibilidade
     * (seg–sáb, 09–19) e a tela passa a rotular o número como estimativa.
     */
    const activePros = Math.max(1, pros.filter((p) => p.active).length);
    const usingFallbackHours = hours.length === 0;
    let openMinutes30 = 0;
    const diasNaConta = new Set<string>();
    const hoje = hojeNaLoja(new Date(now), fuso);
    // a mesma regra da busca por data: fechado é o bloqueio geral que cobre o dia local inteiro
    const fechadoODiaTodo = (dia: string) => {
      const inicio = instanteNaLoja(dia, "00:00", fuso).getTime();
      const fim = instanteNaLoja(somarDias(dia, 1), "00:00", fuso).getTime();
      return fechamentos.some(
        (b) => Date.parse(b.starts_at) <= inicio && Date.parse(b.ends_at) >= fim,
      );
    };
    for (let i = 0; i < WINDOW_KPI_DAYS; i++) {
      const dia = somarDias(hoje, -i);
      if (fechadoODiaTodo(dia)) continue;
      const linha = linhaDoDia(dia, hours, especiais);
      let minutos = 0;
      if (linha) minutos = openMinutesOf(linha);
      else if (usingFallbackHours && FALLBACK_OPEN_HOURS.weekdays.includes(diaDaSemana(dia)))
        minutos = (FALLBACK_OPEN_HOURS.endHour - FALLBACK_OPEN_HOURS.startHour) * 60;
      if (minutos > 0) diasNaConta.add(dia);
      openMinutes30 += minutos;
    }
    const capacityMinutes = Math.max(0, openMinutes30 * activePros);

    // Demanda em minutos: duração real de cada atendimento concluído.
    // o dia fechado sai da conta inteiro, inclusive o que alguém atendeu nele
    const bookedMinutes = completed30.reduce((sum, x) => {
      if (!x.ends_at || !diasNaConta.has(diaNaLoja(x.starts_at, fuso))) return sum;
      const dur = (new Date(x.ends_at).getTime() - new Date(x.starts_at).getTime()) / 60000;
      return sum + (Number.isFinite(dur) && dur > 0 ? dur : 0);
    }, 0);
    const occupancy =
      capacityMinutes > 0 ? Math.min(100, (bookedMinutes / capacityMinutes) * 100) : 0;

    // Horário mais ocioso (dow+hour com menos agendamentos)
    const slotCount: Record<string, number> = {};
    for (const x of last30) {
      const dia = diaDaSemana(diaNaLoja(x.starts_at, fuso));
      const k = `${dia}-${horaNaLoja(x.starts_at, fuso)}`;
      slotCount[k] = (slotCount[k] ?? 0) + 1;
    }
    const businessSlots: string[] = [];
    for (let dow = 1; dow <= 6; dow++)
      for (let h = 9; h < 20; h++) businessSlots.push(`${dow}-${h}`);
    let idlest = businessSlots[0];
    let idlestN = Infinity;
    for (const k of businessSlots) {
      const n = slotCount[k] ?? 0;
      if (n < idlestN) {
        idlestN = n;
        idlest = k;
      }
    }
    const [idlestDow, idlestHour] = idlest.split("-").map(Number);

    // Clientes em risco: com histórico (2+ visitas) e sem visita há AT_RISK_DAYS.
    const byClient = new Map<string, { last: number; visits: number }>();
    for (const x of appts) {
      if (!x.client_id) continue;
      const t = new Date(x.starts_at).getTime();
      const cur = byClient.get(x.client_id) ?? { last: 0, visits: 0 };
      cur.visits += 1;
      cur.last = Math.max(cur.last, t);
      byClient.set(x.client_id, cur);
    }
    const atRisk = Array.from(byClient.values()).filter(
      (c) => c.visits >= 2 && now - c.last > AT_RISK_DAYS * 86400000,
    ).length;
    const recurring = Array.from(byClient.values()).filter((c) => c.visits >= 3).length;

    // Top serviços
    const svcCount: Record<string, number> = {};
    for (const x of completed30)
      if (x.service_id) svcCount[x.service_id] = (svcCount[x.service_id] ?? 0) + 1;
    const topServices = Object.entries(svcCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([id, n]) => ({ name: services.find((s) => s.id === id)?.name ?? "—", count: n }));

    // Top profissionais
    const proCount: Record<string, number> = {};
    for (const x of completed30)
      if (x.professional_id) proCount[x.professional_id] = (proCount[x.professional_id] ?? 0) + 1;
    const topPros = Object.entries(proCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, n]) => ({ name: pros.find((p) => p.id === id)?.name ?? "—", count: n }));

    // Avaliação média
    const avgRating = reviews.length
      ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length
      : 0;

    // Conversão Marketplace
    const { views, bookings, waClicks } = eventos;
    const mpConv = views > 0 ? (bookings / views) * 100 : 0;
    const waConv = waClicks > 0 ? (bookings / waClicks) * 100 : 0;

    /*
     * POTENCIAL ESTIMADO — estimativa, não previsão.
     * Converte os minutos ociosos em "atendimentos equivalentes" pela duração
     * média real do período, multiplica pelo ticket médio real e aplica a
     * premissa CAPTURABLE_IDLE_SHARE. Ticket e duração são reais; a fração
     * capturável é arbitrada e aparece escrita na tela.
     */
    const ticket = completed30.length ? revenue30 / completed30.length : 0;
    const avgDurationMin = completed30.length ? bookedMinutes / completed30.length : 0;
    const idleMinutes = Math.max(0, capacityMinutes - bookedMinutes);
    const idleSlots = avgDurationMin > 0 ? idleMinutes / avgDurationMin : 0;
    const potential = idleSlots * ticket * CAPTURABLE_IDLE_SHARE;

    /*
     * ÍNDICE DZ23 — pesos fixos definidos pelo produto (não é benchmark de
     * mercado). Cada componente e seu peso estão descritos na UI.
     */
    const sOcc = Math.min(100, occupancy * 1.4);
    const sRec = Math.min(100, recurring * 5);
    const sRev = Math.min(100, avgRating * 20);
    const sConv = Math.min(100, mpConv * 10);
    const sFat = Math.min(100, (revenue30 / REVENUE_SCORE_TARGET) * 100);
    const growthScore = Math.round(
      sOcc * 0.3 + sRec * 0.2 + sRev * 0.2 + sConv * 0.15 + sFat * 0.15,
    );

    return {
      revenue30,
      occupancy,
      occupancyIsEstimate: usingFallbackHours,
      capacityHours: Math.round(capacityMinutes / 60),
      bookedHours: Math.round(bookedMinutes / 60),
      activePros,
      idlestDow,
      idlestHour,
      idlestN,
      atRisk,
      recurring,
      topServices,
      topPros,
      avgRating,
      mpConv,
      waConv,
      potential,
      growthScore,
      completed30: completed30.length,
    };
  }, [appts, services, pros, reviews, eventos, hours, especiais, fechamentos, fuso]);

  const insights: Insight[] = useMemo(() => {
    const out: Insight[] = [];
    out.push({
      tone: "info",
      text: `Seu horário mais ocioso é ${WEEKDAYS[kpis.idlestDow]} às ${kpis.idlestHour}h (${kpis.idlestN} agendamentos nos últimos ${WINDOW_KPI_DAYS} dias).`,
    });
    if (kpis.atRisk > 0)
      out.push({
        tone: "warn",
        text: doRamo`Você tem ${kpis.atRisk} clientes em risco: eles têm 2 ou mais visitas no histórico e nenhuma há mais de ${AT_RISK_DAYS} dias.`,
      });
    if (kpis.potential > 100)
      out.push({
        tone: "good",
        text:
          `Estimativa: +R$ ${kpis.potential.toFixed(0)}/mês se ${Math.round(CAPTURABLE_IDLE_SHARE * 100)}% dos horários vagos ` +
          `forem preenchidos ao ticket médio atual. É uma projeção sobre premissa, não uma receita prevista.`,
      });
    if (kpis.topServices[0])
      out.push({
        tone: "good",
        text: `Serviço "${kpis.topServices[0].name}" lidera com ${kpis.topServices[0].count} atendimentos.`,
      });
    if (kpis.avgRating > 0 && kpis.avgRating < 4)
      out.push({
        tone: "warn",
        text: doRamo`Avaliação média ${kpis.avgRating.toFixed(1)}★ nos últimos ${WINDOW_HISTORY_DAYS} dias; atenção à experiência do cliente.`,
      });
    if (kpis.mpConv > 0)
      out.push({
        tone: "info",
        text: `Conversão no marketplace: ${kpis.mpConv.toFixed(1)}% (visualizações → agendamento, ${WINDOW_KPI_DAYS} dias).`,
      });
    return out;
  }, [kpis, doRamo]);

  // números de outra loja (troca em andamento) não aparecem: fica carregando
  if (loading || !shop || lojaDosDados !== shop.id) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  // Leitura que falhou (qualquer página): os números NÃO aparecem. Somar o que veio e mostrar como
  // total daria receita, ocupação e conversão menores que o real, com cara de resultado de verdade.
  if (leituraIncompleta) {
    return (
      <div className="space-y-6 p-4 md:p-6">
        <AvisoDeErro
          mensagem="Alguns dados não carregaram. Tente de novo."
          onTentar={() => {
            setLoading(true);
            setTentativa((n) => n + 1);
          }}
        />
      </div>
    );
  }

  const cls = classify(kpis.growthScore);

  return (
    <div className="space-y-6 p-4 md:p-6">
      <header className="flex items-start justify-between flex-wrap gap-3">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Sparkles className="h-6 w-6 text-primary" /> Consultor de crescimento
          </h1>
          <p className="text-sm text-muted-foreground">
            Histórico dos últimos {WINDOW_HISTORY_DAYS} dias; receita, ocupação e conversão sobre os
            últimos {WINDOW_KPI_DAYS} dias.
          </p>
        </div>
        <Card className="p-4 min-w-[240px]">
          <div className="flex items-center gap-4">
            <Trophy className="h-8 w-8 text-primary" />
            <div>
              <div className="text-3xl font-bold">
                {kpis.growthScore}
                <span className="text-base text-muted-foreground">/100</span>
              </div>
              {/* outline: sem o hover de primary a 80% da variante padrão sobre a cor do selo */}
              <Badge variant="outline" className={`border-transparent ${cls.color}`}>
                {cls.label}
              </Badge>
            </div>
          </div>
          {/* O índice é uma régua interna com pesos escolhidos pelo produto.
              Sem essa nota, o número passa por medida objetiva de mercado. */}
          <p className="text-xs text-muted-foreground mt-2 max-w-[260px]">
            {doRamo(
              "Índice interno Brizu, pesos fixos: ocupação 30%, clientes recorrentes 20%, avaliação 20%, conversão da vitrine 15%, faturamento 15% (referência de R$",
            )}{" "}
            {REVENUE_SCORE_TARGET.toLocaleString("pt-BR")}/mês). Não é comparação de mercado.
          </p>
        </Card>
      </header>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Kpi
          icon={DollarSign}
          label={`Receita ${WINDOW_KPI_DAYS}d`}
          value={`R$ ${kpis.revenue30.toFixed(0)}`}
          hint="Soma dos atendimentos concluídos."
        />
        <Kpi
          icon={TrendingUp}
          label="Ocupação"
          value={`${kpis.occupancy.toFixed(0)}%`}
          hint={
            kpis.occupancyIsEstimate
              ? `Estimativa: estabelecimento sem horário de funcionamento cadastrado, assumindo seg–sáb ${FALLBACK_OPEN_HOURS.startHour}h–${FALLBACK_OPEN_HOURS.endHour}h × ${kpis.activePros} profissional(is).`
              : `${kpis.bookedHours}h atendidas de ${kpis.capacityHours}h abertas (horário cadastrado × ${kpis.activePros} profissional(is)). Dias fechados não entram na conta; bloqueio de parte do dia ainda conta como horário livre.`
          }
        />
        <Kpi
          icon={Calendar}
          label={`Atendimentos ${WINDOW_KPI_DAYS}d`}
          value={String(kpis.completed30)}
        />
        <Kpi
          icon={Users}
          label={doRamo("Clientes recorrentes")}
          value={String(kpis.recurring)}
          hint={`3+ visitas nos últimos ${WINDOW_HISTORY_DAYS} dias.`}
        />
        <Kpi
          icon={AlertTriangle}
          label={doRamo("Clientes em risco")}
          value={String(kpis.atRisk)}
          hint={`Sem visita há mais de ${AT_RISK_DAYS} dias.`}
        />
        <Kpi
          icon={Star}
          label="Avaliação média"
          value={kpis.avgRating ? `${kpis.avgRating.toFixed(1)}★` : "—"}
          hint={`Avaliações dos últimos ${WINDOW_HISTORY_DAYS} dias.`}
        />
        <Kpi
          icon={TrendingUp}
          label="Conv. Vitrine"
          value={`${kpis.mpConv.toFixed(1)}%`}
          hint={`Visualizações → agendamento, ${WINDOW_KPI_DAYS} dias.`}
        />
        <Kpi
          icon={TrendingUp}
          label="Conv. WhatsApp"
          value={`${kpis.waConv.toFixed(1)}%`}
          hint={`Cliques no WhatsApp → agendamento, ${WINDOW_KPI_DAYS} dias.`}
        />
      </div>

      <Card className="p-5">
        {/* Antes esta seção se chamava "Insights da Sofia". Nenhuma chamada de IA
            acontece aqui: são regras fixas avaliadas no navegador. Levar o nome
            da IA sugeria uma análise que não existe. */}
        <h2 className="font-semibold mb-1 flex items-center gap-2">
          <Activity className="h-4 w-4 text-primary" /> Sinais da sua operação
        </h2>
        <p className="text-xs text-muted-foreground mb-3">
          Regras fixas calculadas sobre os seus dados do período. Não passa por IA.
        </p>
        <ul className="space-y-2">
          {insights.map((i, k) => (
            <li
              key={k}
              className={`text-sm p-3 rounded-md border ${
                i.tone === "good"
                  ? "bg-status-sucesso/10 border-status-sucesso/30"
                  : i.tone === "warn"
                    ? "bg-status-aviso/10 border-status-aviso/30"
                    : "bg-muted border-border"
              }`}
            >
              {i.text}
            </li>
          ))}
        </ul>
      </Card>

      <div className="grid md:grid-cols-2 gap-4">
        <Card className="p-5">
          <h2 className="font-semibold mb-3">Top serviços ({WINDOW_KPI_DAYS}d)</h2>
          {kpis.topServices.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sem dados.</p>
          ) : (
            <ul className="space-y-2">
              {kpis.topServices.map((s, k) => (
                <li key={k} className="flex items-center justify-between text-sm">
                  <span>{s.name}</span>
                  <Badge variant="secondary">{s.count}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold mb-3">Profissionais destaque ({WINDOW_KPI_DAYS}d)</h2>
          {kpis.topPros.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sem dados.</p>
          ) : (
            <ul className="space-y-2">
              {kpis.topPros.map((p, k) => (
                <li key={k} className="flex items-center justify-between text-sm">
                  <span>{p.name}</span>
                  <Badge variant="secondary">{p.count} atend.</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function Kpi({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof Users;
  label: string;
  value: string;
  /** Premissa/origem do número — sempre visível, nunca só em comentário. */
  hint?: string;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>
      <div className="text-xl font-bold">{value}</div>
      {hint && <p className="text-xs text-muted-foreground mt-1 leading-snug">{hint}</p>}
    </Card>
  );
}
