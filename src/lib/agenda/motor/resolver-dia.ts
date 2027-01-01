/**
 * Motor de horários, etapa RESOLVER: regras puras sobre o dia já lido. Sem rede, sem banco e sem
 * relógio próprio (o instante de agora vem de quem chama). A etapa LER fica em
 * availability.server.ts, que busca os dados e entrega aqui.
 *
 * Duas funções, na ordem em que o motor as usa:
 *  - triagemDoDia: com o que a primeira rodada de leituras trouxe, diz quem entra no cálculo (ou
 *    por que não há horários). É dela que sai a lista de profissionais da segunda leitura.
 *  - resolverDia: com o dia completo, gera os horários livres (e, se pedido, os tomados).
 */
import { diaTemExpediente } from "@/lib/agenda/expediente/business-hours";
import { dataDoDiaFechado } from "@/lib/agenda/expediente/feriados-agenda";
import {
  addLocalDays,
  cabeNoExpediente,
  isValidTimeZone,
  linhaDoDia,
  zonedLocalEpoch,
  type DiaEspecial,
  type LinhaExpediente,
} from "./tempo-da-loja";

export type SlotOut = {
  starts_at: string;
  ends_at: string;
  professional_id: string;
  professional_name: string;
  label: string; // HH:mm em pt-BR
};

/** Horário tomado, para a tela mostrar riscado: só a hora, nunca quem nem por quê. */
export type OcupadoOut = Pick<SlotOut, "starts_at" | "professional_id" | "label">;

/** Intervalo [início, fim) em epoch (ms). */
export type Faixa = readonly [number, number];

export type ProfissionalDoDia = { id: string; name: string };

export type BloqueioDoDia = {
  /** nulo: bloqueio da loja inteira */
  professional_id: string | null;
  starts_at: string;
  ends_at: string;
  reason?: string | null;
};

type OcupacaoDoProfissional = { professional_id: string; starts_at: string; ends_at: string };

/** O que a primeira rodada de leituras traz e basta para a triagem. */
export type BaseDoDia = {
  expediente: readonly LinhaExpediente[];
  /** horários especiais por data; vazio: só a semana */
  especiais?: readonly DiaEspecial[];
  /** profissionais ativos da loja */
  profissionais: readonly ProfissionalDoDia[];
  /** quem faz o serviço pedido; nulo: sem filtro pelo serviço */
  quemFaz: ReadonlySet<string> | null;
  bloqueios: readonly BloqueioDoDia[];
};

/** O dia inteiro lido, pronto para resolver. */
export type DiaDaLoja = {
  /** fuso IANA da loja, sem padrão: vazio ou inválido dá shop_timezone_invalid */
  timeZone: string;
  expediente: readonly LinhaExpediente[];
  /** horários especiais por data; vazio: só a semana */
  especiais?: readonly DiaEspecial[];
  /** só quem entra no cálculo (a saída da triagem) */
  profissionais: readonly ProfissionalDoDia[];
  atendimentos: readonly OcupacaoDoProfissional[];
  bloqueios: readonly BloqueioDoDia[];
  /** reservas temporárias de horário (appointment_holds) ainda vivas */
  reservas: readonly OcupacaoDoProfissional[];
  agendaExterna: ReadonlyArray<{ professional_id: string; start_time: string; end_time: string }>;
  /**
   * As janelas em que cada profissional atende, em epoch (jornadasDoDia). Regras:
   *  - profissional sem chave aqui segue só o expediente da loja;
   *  - com chave, só há horário dentro das janelas (as que se encostam valem como uma), e ainda
   *    dentro do expediente da loja (a janela nunca abre a loja fora de hora);
   *  - lista vazia: não atende no dia (entra em `ausentes` quando os tomados são pedidos);
   *  - fora da janela não é horário "tomado": não aparece riscado, como o intervalo da loja.
   */
  jornadas?: Readonly<Record<string, readonly Faixa[]>>;
  /** duração própria de cada profissional no serviço pedido, em minutos; sem chave: a do pedido */
  duracoes?: Readonly<Record<string, number>>;
};

export type PedidoDoDia = {
  /** YYYY-MM-DD, local à loja */
  dateISO: string;
  duracaoMin: number;
  stepMinutes: number;
  /** guarda de segurança contra laço sem fim; não é critério normal de parada */
  maxPerProfessional: number;
  somenteNoExpediente: boolean;
  incluirOcupados: boolean;
};

export type ResultadoDoDia = {
  slots: SlotOut[];
  /** Conjunto de razões que impediram a geração (vazio se houver slots). */
  notes: string[];
  ocupados?: OcupadoOut[];
  /** Profissionais que não atendem no dia (folga, férias, ausência): sem grade. */
  ausentes?: string[];
};

/** A lista é curta por construção (um dia); o teto (24 h de 5 em 5 min) só protege a resposta. */
const MAX_OCUPADOS_POR_PROFISSIONAL = 288;

/** As folgas (com o intervalo da loja) vão da abertura ao fechamento sem brecha? */
function cobreOExpediente(
  folgas: readonly Faixa[],
  intervalo: Faixa | null,
  abre: number,
  fecha: number,
): boolean {
  if (folgas.length === 0) return false;
  let ate = abre;
  for (const [ini, fim] of [...folgas, ...(intervalo ? [intervalo] : [])].sort(
    (a, b) => a[0] - b[0],
  )) {
    if (ini > ate) break;
    ate = Math.max(ate, fim);
  }
  return ate >= fecha;
}

/** O que sobra de [abre, fecha) fora das janelas: o tempo em que o profissional não atende. */
function foraDasJanelas(janelas: readonly Faixa[], abre: number, fecha: number): Faixa[] {
  const fora: Faixa[] = [];
  let ate = abre;
  for (const [ini, fim] of [...janelas].sort((a, b) => a[0] - b[0])) {
    if (fim <= ate) continue;
    if (ini >= fecha) break;
    if (ini > ate) fora.push([ate, ini]);
    ate = Math.max(ate, fim);
  }
  if (ate < fecha) fora.push([ate, fecha]);
  return fora;
}

const emFaixa = (inicio: string, fim: string): Faixa => [
  new Date(inicio).getTime(),
  new Date(fim).getTime(),
];

/**
 * Quem entra no cálculo do dia. Devolve as razões quando não há o que calcular, na ordem de
 * sempre: loja sem expediente configurado, sem profissionais ativos, profissional pedido fora da
 * lista (ou ninguém faz o serviço) e loja fechada no dia (feriado ou "Outro dia fechado").
 */
export function triagemDoDia(
  base: BaseDoDia,
  pedido: {
    dateISO: string;
    professionalId: string | null;
    dayStartEpoch: number;
    dayEndEpoch: number;
  },
): { notes: string[] } | { profissionais: ProfissionalDoDia[] } {
  // loja sem nenhum dia na semana ainda atende numa data com horário especial
  if (
    !base.expediente.some((h) => diaTemExpediente(h)) &&
    !diaTemExpediente(linhaDoDia(pedido.dateISO, base.expediente, base.especiais))
  ) {
    return { notes: ["business_hours_not_configured"] };
  }
  if (base.profissionais.length === 0) {
    return { notes: ["no_active_professionals"] };
  }
  const profissionais = base.profissionais.filter(
    (p) =>
      (!pedido.professionalId || p.id === pedido.professionalId) &&
      (!base.quemFaz || base.quemFaz.has(p.id)),
  );
  if (profissionais.length === 0) {
    return { notes: ["professional_not_found"] };
  }
  // Dia em que a loja fecha (Funcionamento: feriado nacional, feriado da cidade ou
  // do estado, ou "Outro dia fechado"): bloqueio da loja inteira. Os horários já
  // sairiam vazios pelo bloqueio; a nota diz o porquê (sem ela, o bloqueio da loja
  // viraria "o profissional não atende neste dia"). Só vale se o bloqueio cobre o
  // dia local inteiro (a marca sozinha não basta).
  const feriadoFechado = base.bloqueios.some(
    (b) =>
      !b.professional_id &&
      dataDoDiaFechado(b.reason) === pedido.dateISO &&
      new Date(b.starts_at).getTime() <= pedido.dayStartEpoch &&
      new Date(b.ends_at).getTime() >= pedido.dayEndEpoch,
  );
  if (feriadoFechado) {
    return { notes: ["shop_closed_holiday"] };
  }
  return { profissionais };
}

/** Da abertura ao fechamento do dia, com o intervalo; ou por que o dia não tem horário. */
export function janelaDoDia(
  dia: Pick<DiaDaLoja, "timeZone" | "expediente" | "especiais">,
  dateISO: string,
): { notes: string[] } | { abre: number; fecha: number; intervalo: Faixa | null } {
  const { timeZone } = dia;

  if (!timeZone || !isValidTimeZone(timeZone)) {
    return { notes: ["shop_timezone_invalid"] };
  }
  const dayEndEpoch = zonedLocalEpoch(addLocalDays(dateISO, 1), "00:00", timeZone);
  const bh = linhaDoDia(dateISO, dia.expediente, dia.especiais);
  if (!diaTemExpediente(bh)) {
    return { notes: ["shop_closed_this_weekday"] };
  }

  const dayOpen = zonedLocalEpoch(dateISO, bh.opens_at, timeZone);
  let dayClose = zonedLocalEpoch(dateISO, bh.closes_at, timeZone);
  if (dayOpen !== null && dayClose !== null && dayClose <= dayOpen) {
    dayClose = zonedLocalEpoch(addLocalDays(dateISO, 1), bh.closes_at, timeZone);
  }
  if (dayEndEpoch === null || dayOpen === null || dayClose === null || dayClose <= dayOpen) {
    return { notes: ["shop_timezone_invalid"] };
  }
  let breakRange: Faixa | null = null;
  if (bh.break_start && bh.break_end) {
    let breakStart = zonedLocalEpoch(dateISO, bh.break_start, timeZone);
    let breakEnd = zonedLocalEpoch(dateISO, bh.break_end, timeZone);
    if (breakStart !== null && dayClose > dayEndEpoch && breakStart < dayOpen) {
      breakStart = zonedLocalEpoch(addLocalDays(dateISO, 1), bh.break_start, timeZone);
    }
    if (breakStart !== null && breakEnd !== null && breakEnd <= breakStart) {
      breakEnd = zonedLocalEpoch(addLocalDays(dateISO, 1), bh.break_end, timeZone);
    }
    if (breakStart === null || breakEnd === null || breakEnd <= breakStart) {
      return { notes: ["shop_timezone_invalid"] };
    }
    breakRange = [breakStart, breakEnd];
  }
  return { abre: dayOpen, fecha: dayClose, intervalo: breakRange };
}

/** Um dia do horário próprio de um profissional (professional_regular_schedule). */
export type LinhaDoProfissional = {
  professional_id: string;
  weekday: number;
  trabalha: boolean | null;
  start_time: string | null;
  end_time: string | null;
  pausa_inicio: string | null;
  pausa_fim: string | null;
};

/**
 * As janelas de quem tem horário próprio. A janela é do dia em que abre, mesmo passando da
 * meia-noite: por isso entram os dias vizinhos do expediente pedido e o da noite de ontem. ESPELHO de
 * private.brizu_no_expediente com profissional (20261124003700); os casos de
 * tests/sql/horario-do-profissional.sql valem para os dois.
 */
export function jornadasDoDia(
  linhas: readonly LinhaDoProfissional[],
  timeZone: string,
  dateISO: string,
): Record<string, Faixa[]> {
  const semanas = new Map<string, LinhaExpediente[]>();
  for (const l of linhas) {
    // linha de antes da 20261124003700: sem efeito, como no banco
    if (l.trabalha === null) continue;
    const semana = semanas.get(l.professional_id) ?? [];
    semanas.set(l.professional_id, semana);
    semana.push({
      weekday: l.weekday,
      opens_at: l.start_time,
      closes_at: l.end_time,
      break_start: l.pausa_inicio,
      break_end: l.pausa_fim,
      closed: !l.trabalha,
    });
  }
  const janelas = (expediente: LinhaExpediente[], data: string): Faixa[] => {
    const janela = janelaDoDia({ timeZone, expediente }, data);
    if ("notes" in janela) return [];
    const { abre, fecha, intervalo } = janela;
    const partes: Faixa[] = intervalo
      ? [
          [abre, Math.min(intervalo[0], fecha)],
          [Math.max(intervalo[1], abre), fecha],
        ]
      : [[abre, fecha]];
    return partes.filter(([ini, fim]) => fim > ini);
  };
  return Object.fromEntries(
    [...semanas].map(([id, semana]) => [
      id,
      [-2, -1, 0, 1].flatMap((dias) => janelas(semana, addLocalDays(dateISO, dias))),
    ]),
  );
}

/** Os horários do dia. `agora` é o instante de quem chama (epoch): nada antes dele é oferecido. */
export function resolverDia(dia: DiaDaLoja, pedido: PedidoDoDia, agora: number): ResultadoDoDia {
  const { timeZone } = dia;
  const { dateISO, incluirOcupados, somenteNoExpediente } = pedido;
  const notes: string[] = [];
  const janela = janelaDoDia(dia, dateISO);
  if ("notes" in janela) return { slots: [], notes: janela.notes };
  const { abre: dayOpen, fecha: dayClose, intervalo: breakRange } = janela;

  const stepMs = pedido.stepMinutes * 60_000;
  const out: SlotOut[] = [];
  const ocupados: OcupadoOut[] = [];
  const ausentes: string[] = [];
  // um formatador por chamada: criar um a cada horário era quase todo o custo do cálculo
  const formatoDoRotulo = new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
  });
  const rotulo = (instante: Date) => formatoDoRotulo.format(instante);

  for (const p of dia.profissionais) {
    const durationMs = (dia.duracoes?.[p.id] ?? pedido.duracaoMin) * 60_000;
    const bloqueiosDele = dia.bloqueios.filter(
      (b) => !b.professional_id || b.professional_id === p.id,
    );
    const externaDele = dia.agendaExterna.filter((block) => block.professional_id === p.id);
    const busy: Array<[number, number]> = [
      ...dia.atendimentos
        .filter((a) => a.professional_id === p.id)
        .map((a) => [...emFaixa(a.starts_at, a.ends_at)] as [number, number]),
      ...bloqueiosDele.map((b) => [...emFaixa(b.starts_at, b.ends_at)] as [number, number]),
      ...dia.reservas
        .filter((hold) => hold.professional_id === p.id)
        .map((hold) => [...emFaixa(hold.starts_at, hold.ends_at)] as [number, number]),
      ...externaDele.map(
        (block) => [...emFaixa(block.start_time, block.end_time)] as [number, number],
      ),
    ];
    // o intervalo e o que fica fora da jornada entram só depois: não é horário "ocupado", a
    // loja (ou o profissional) está parada
    const tomados = [...busy];
    if (breakRange) busy.push([breakRange[0], breakRange[1]]);
    const jornada = dia.jornadas?.[p.id];
    const foraDaJornada = jornada ? foraDasJanelas(jornada, dayOpen, dayClose) : [];
    for (const [ini, fim] of foraDaJornada) busy.push([ini, fim]);
    const livresAntes = out.length;

    let cursor = Math.max(dayOpen, agora);
    cursor = Math.ceil(cursor / stepMs) * stepMs;

    let added = 0;
    while (cursor + durationMs <= dayClose && added < pedido.maxPerProfessional) {
      const slotEnd = cursor + durationMs;
      const conflict =
        busy.some(([bs, be]) => cursor < be && slotEnd > bs) ||
        (somenteNoExpediente &&
          !cabeNoExpediente(dia.expediente, cursor, slotEnd, timeZone, dia.especiais));
      if (!conflict) {
        const startDate = new Date(cursor);
        out.push({
          starts_at: startDate.toISOString(),
          ends_at: new Date(slotEnd).toISOString(),
          professional_id: p.id,
          professional_name: p.name,
          label: rotulo(startDate),
        });
        added += 1;
        cursor += Math.max(stepMs, durationMs);
      } else {
        cursor += stepMs;
      }
    }

    if (!incluirOcupados) continue;
    // bloqueio (manual ou da agenda externa) ou jornada que tira o expediente inteiro não é
    // lotação: o profissional não atende no dia
    const folgas: Faixa[] = [
      ...bloqueiosDele.map((b) => [Date.parse(b.starts_at), Date.parse(b.ends_at)] as const),
      ...externaDele.map((b) => [Date.parse(b.start_time), Date.parse(b.end_time)] as const),
      ...foraDaJornada,
    ];
    if (cobreOExpediente(folgas, breakRange, dayOpen, dayClose)) {
      ausentes.push(p.id);
      continue;
    }
    // grade do serviço, alinhada como a dos livres; nunca repete nem cruza um horário livre
    const livres = out
      .slice(livresAntes)
      .map((s) => [Date.parse(s.starts_at), Date.parse(s.ends_at)] as const);
    const cruza = (faixas: readonly Faixa[], de: number) =>
      faixas.some(([ini, fim]) => de < fim && de + durationMs > ini);
    const passo = Math.max(stepMs, durationMs);
    let mostrados = 0;
    for (
      let t = Math.ceil(dayOpen / stepMs) * stepMs;
      t + durationMs <= dayClose && mostrados < MAX_OCUPADOS_POR_PROFISSIONAL;
      t += passo
    ) {
      if (t < agora || !cruza(tomados, t) || cruza(livres, t)) continue;
      if (breakRange && cruza([breakRange], t)) continue;
      if (cruza(foraDaJornada, t)) continue;
      const inicio = new Date(t);
      ocupados.push({
        starts_at: inicio.toISOString(),
        professional_id: p.id,
        label: rotulo(inicio),
      });
      mostrados += 1;
    }
  }

  if (out.length === 0 && notes.length === 0) notes.push("fully_booked");
  return incluirOcupados ? { slots: out, notes, ocupados, ausentes } : { slots: out, notes };
}
