// SERVER-ONLY · Motor único de disponibilidade (fonte única de verdade).
// Consumido por: Sofia (WhatsApp), página pública /agendar, agenda admin.
//
// Regras:
// - Consulta business_hours, appointments e barber_schedule_blocks (inclui feriados fechados).
// - Falha fechado quando uma dependência não responde ou não há horário configurado.
// - Timezone: sempre a configurada na loja; datas YYYY-MM-DD são locais à loja.

import { FILTRO_LIBERA_HORARIO } from "@/lib/estados-agendamento";
import { diaTemExpediente } from "@/lib/agenda/expediente/business-hours";
import { dataValida, diaDaSemana } from "@/lib/shop-clock";
import { dataDoDiaFechado } from "./agenda/expediente/feriados-agenda";

export type SlotOut = {
  starts_at: string;
  ends_at: string;
  professional_id: string;
  professional_name: string;
  label: string; // HH:mm em pt-BR
};

/** Horário tomado, para a tela mostrar riscado: só a hora, nunca quem nem por quê. */
export type OcupadoOut = Pick<SlotOut, "starts_at" | "professional_id" | "label">;

/** A lista é curta por construção (um dia); o teto (24 h de 5 em 5 min) só protege a resposta. */
const MAX_OCUPADOS_POR_PROFISSIONAL = 288;

/** As folgas (com o intervalo da loja) vão da abertura ao fechamento sem brecha? */
function cobreOExpediente(
  folgas: ReadonlyArray<readonly [number, number]>,
  intervalo: readonly [number, number] | null,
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

export type ComputeOpts = {
  /** Devolve também os horários tomados (só a consulta pública pede). */
  incluirOcupados?: boolean;
  shopId: string;
  /** YYYY-MM-DD */
  dateISO: string;
  /** Duração em minutos. Se omitido, usa serviço; se nenhum, default 30. */
  durationMinutes?: number;
  /** Filtra por profissional. Omita para considerar todos os ativos. */
  professionalId?: string | null;
  /** Filtra por serviço (define duração quando duração não for passada). */
  serviceId?: string | null;
  /** Guarda de segurança contra loop infinito (default 200). Não é critério normal de parada. */
  maxPerProfessional?: number;
  /** Passo de varredura em minutos (default 15). */
  stepMinutes?: number;
  /**
   * Ignora este agendamento ao calcular ocupação. Usado ao REMARCAR: o próprio
   * horário atual do cliente não pode contar como ocupado, senão o motor esconde
   * exatamente a faixa que ele já tem e a remarcação para 30 min depois aparece
   * como indisponível.
   */
  excludeAppointmentId?: string | null;
  /**
   * Não conta como ocupadas as travas (appointment_holds) deste usuário: a
   * reserva em andamento do PRÓPRIO cliente não esconde o horário dele. Desde a
   * 20261124002310 o banco (reschedule_appointment_authorized) recusa remarcar
   * para cima dela com horario_reservado_pagamento e a tela mostra a recusa;
   * esconder esse horário da lista é pendência BAIXA (PLANO-BRIZU.md, F26).
   */
  ignorarTravasDe?: string | null;
  /**
   * Só devolve horários que cabem no expediente pela regra do banco
   * (cabeNoExpediente, espelho de reschedule_appointment_authorized,
   * migração 20261124002030). Usado na remarcação do cliente: a lista não
   * mostra o que o banco recusaria.
   */
  somenteNoExpediente?: boolean;
  /**
   * Fuso da loja já lido por quem chama (mesma coluna shops.timezone): poupa uma
   * ida ao banco. Passa pela mesma validação; omitido, o motor lê a loja.
   */
  fusoDaLoja?: string | null;
  /**
   * Com um serviço, o motor só considera quem o FAZ (professional_services), a regra de
   * list_public_booking_professionals e da gravação pública (dz23_validate_public_booking:
   * professional_service_mismatch). `true` desliga o filtro: só para quem grava sem essa regra, a
   * equipe no painel (book_appointment_safe) e a remarcação de um atendimento que já existe.
   */
  qualquerProfissionalDaLoja?: boolean;
};

/**
 * Opções do motor para a REMARCAÇÃO do cliente (getRescheduleAvailability),
 * com a mesma regra de reschedule_appointment_authorized (20261124002030):
 * duração GRAVADA no agendamento (ends_at - starts_at, nunca a do serviço
 * hoje), o próprio horário não conta como ocupado, a trava do próprio cliente
 * não esconde o horário e só o que cabe no expediente. Duração inválida:
 * null (o banco recusa com invalid_time).
 */
export function opcoesDaRemarcacao(
  apt: {
    id: string;
    shop_id: string;
    professional_id: string;
    service_id: string | null;
    starts_at: string;
    ends_at: string;
  },
  dateISO: string,
  userId: string,
): ComputeOpts | null {
  const duracaoMs = new Date(apt.ends_at).getTime() - new Date(apt.starts_at).getTime();
  if (!Number.isFinite(duracaoMs) || duracaoMs <= 0) return null;
  return {
    shopId: apt.shop_id,
    dateISO,
    professionalId: apt.professional_id,
    serviceId: apt.service_id,
    durationMinutes: duracaoMs / 60_000,
    excludeAppointmentId: apt.id,
    ignorarTravasDe: userId,
    somenteNoExpediente: true,
    // o atendimento já existe com este profissional; a remarcação no banco não exige o vínculo
    qualquerProfissionalDaLoja: true,
  };
}

export type LinhaExpediente = {
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  break_start?: string | null;
  break_end?: string | null;
  closed: boolean;
};

/** Data local (YYYY-MM-DD) de um instante no fuso da loja. */
function dataLocalDoInstante(epoch: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(epoch));
}

/**
 * O horário [inicio, fim) cabe no expediente da loja? ESPELHO da conferência
 * de reschedule_appointment_authorized (migração 20261124002030); os casos de
 * tests/sql/cliente-remarca-expediente.sql valem para os dois
 * (tests/unit/remarcar-expediente.test.ts):
 *   - o dia local do início e o dia anterior (expediente que passa da
 *     meia-noite pertence ao dia em que abre);
 *   - dia aberto (diaTemExpediente); fecha <= abre: fecha no dia seguinte;
 *   - o horário inteiro entre abrir e fechar, sem encostar na pausa (pausa
 *     que passa da meia-noite vai para o dia seguinte, como no motor).
 */
export function cabeNoExpediente(
  linhas: readonly LinhaExpediente[],
  inicio: number,
  fim: number,
  timeZone: string,
): boolean {
  if (!isValidTimeZone(timeZone) || !(fim > inicio)) return false;
  const diaLocal = dataLocalDoInstante(inicio, timeZone);
  for (const dia of [diaLocal, addLocalDays(diaLocal, -1)]) {
    const bh = linhas.find((h) => h.weekday === diaDaSemana(dia));
    if (!diaTemExpediente(bh)) continue;
    // horário de parede que não existe no fuso (salto do horário de verão): o
    // dia não vale. MESMA lista de horários conferida pelo banco.
    const amanha = addLocalDays(dia, 1);
    const paredes: Array<[string, string]> = [
      [dia, bh.opens_at],
      [dia, bh.closes_at],
      [amanha, bh.closes_at],
      [dia, bh.break_start ?? bh.opens_at],
      [amanha, bh.break_start ?? bh.opens_at],
      [dia, bh.break_end ?? bh.opens_at],
      [amanha, bh.break_end ?? bh.opens_at],
      [amanha, "00:00"],
    ];
    if (paredes.some(([d, h]) => zonedLocalEpoch(d, h, timeZone) === null)) continue;
    const abre = zonedLocalEpoch(dia, bh.opens_at, timeZone);
    let fecha = zonedLocalEpoch(dia, bh.closes_at, timeZone);
    if (abre === null || fecha === null) continue;
    if (fecha <= abre) fecha = zonedLocalEpoch(addLocalDays(dia, 1), bh.closes_at, timeZone);
    if (fecha === null || inicio < abre || fim > fecha) continue;
    if (bh.break_start && bh.break_end) {
      const fimDoDia = zonedLocalEpoch(addLocalDays(dia, 1), "00:00", timeZone);
      let pi = zonedLocalEpoch(dia, bh.break_start, timeZone);
      if (pi !== null && fimDoDia !== null && fecha > fimDoDia && pi < abre) {
        pi = zonedLocalEpoch(addLocalDays(dia, 1), bh.break_start, timeZone);
      }
      let pf = zonedLocalEpoch(dia, bh.break_end, timeZone);
      if (pi !== null && pf !== null && pf <= pi) {
        pf = zonedLocalEpoch(addLocalDays(dia, 1), bh.break_end, timeZone);
      }
      if (pi === null || pf === null) continue;
      if (inicio < pf && fim > pi) continue;
    }
    return true;
  }
  return false;
}

export function addLocalDays(dateISO: string, days: number): string {
  const [year, month, day] = dateISO.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
    return true;
  } catch {
    return false;
  }
}

export function zonedLocalEpoch(dateISO: string, hhmm: string, timeZone: string): number | null {
  const [year, month, day] = dateISO.split("-").map(Number);
  const [hour, minute] = hhmm.split(":").map(Number);
  const targetWallClock = Date.UTC(year, month - 1, day, hour, minute, 0);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const partsAt = (epoch: number) => {
    const values = Object.fromEntries(
      formatter
        .formatToParts(new Date(epoch))
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, Number(part.value)]),
    );
    return {
      year: values.year,
      month: values.month,
      day: values.day,
      hour: values.hour,
      minute: values.minute,
      second: values.second,
    };
  };

  let candidate = targetWallClock;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const represented = partsAt(candidate);
    const representedWallClock = Date.UTC(
      represented.year,
      represented.month - 1,
      represented.day,
      represented.hour,
      represented.minute,
      represented.second,
    );
    candidate += targetWallClock - representedWallClock;
  }

  const final = partsAt(candidate);
  return final.year === year &&
    final.month === month &&
    final.day === day &&
    final.hour === hour &&
    final.minute === minute
    ? candidate
    : null;
}

// (jsonb shops.business_hours não é mais lido aqui — a tabela business_hours é
// a única fonte de verdade, populada por seed_default_business_hours em toda
// criação de loja.)

export async function computeShopAvailability(opts: ComputeOpts): Promise<{
  slots: SlotOut[];
  /** Conjunto de razões que impediram a geração (vazio se houver slots). */
  notes: string[];
  ocupados?: OcupadoOut[];
  /** Profissionais que não atendem no dia (folga, férias, ausência): sem grade. */
  ausentes?: string[];
}> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const {
    shopId,
    dateISO,
    professionalId = null,
    serviceId = null,
    durationMinutes,
    maxPerProfessional = 200,
    stepMinutes = 15,
    excludeAppointmentId = null,
    ignorarTravasDe = null,
    somenteNoExpediente = false,
    fusoDaLoja,
    incluirOcupados = false,
    qualquerProfissionalDaLoja = false,
  } = opts;

  const notes: string[] = [];
  // data fora do calendário (ex.: 2026-02-31, formato errado): sem horários e
  // sem consulta, ANTES de qualquer cálculo de instante (que lançaria erro)
  if (!dataValida(dateISO)) {
    return { slots: [], notes: ["invalid_date"] };
  }
  const shopR =
    fusoDaLoja === undefined
      ? await supabaseAdmin.from("shops").select("timezone").eq("id", shopId).maybeSingle()
      : { data: { timezone: fusoDaLoja }, error: null };
  const timeZone = (shopR.data as { timezone?: string | null } | null)?.timezone?.trim() ?? "";
  if (shopR.error || !timeZone || !isValidTimeZone(timeZone)) {
    return { slots: [], notes: ["shop_timezone_invalid"] };
  }

  const dayStartEpoch = zonedLocalEpoch(dateISO, "00:00", timeZone);
  const dayEndEpoch = zonedLocalEpoch(addLocalDays(dateISO, 1), "00:00", timeZone);
  if (dayStartEpoch === null || dayEndEpoch === null) {
    return { slots: [], notes: ["shop_timezone_invalid"] };
  }
  const dayStart = new Date(dayStartEpoch).toISOString();
  // A OCUPAÇÃO é lida até o fim do dia seguinte: o expediente que passa da
  // meia-noite (abre 20:00, fecha 02:00) gera horários depois das 00:00, e um
  // agendamento, bloqueio ou trava às 01:00 tem de contar (auditoria 002030,
  // rodada 2). Ocupação além do fechamento não afeta nenhum horário gerado.
  const consultaFimEpoch = zonedLocalEpoch(addLocalDays(dateISO, 2), "00:00", timeZone);
  const dayEnd = new Date(consultaFimEpoch ?? dayEndEpoch + 24 * 60 * 60_000).toISOString();

  if (dayEndEpoch <= Date.now()) {
    return { slots: [], notes: ["booking_date_in_past"] };
  }
  if (dayStartEpoch > Date.now() + 90 * 24 * 60 * 60_000) {
    return { slots: [], notes: ["booking_too_far_ahead"] };
  }

  // Travas e bloqueios da agenda externa dependem dos profissionais considerados.
  // Com um profissional pedido, a lista é ele mesmo (se estiver ativo): a leitura
  // corre junto das outras, em vez de esperar a lista de ativos.
  // Uma leitura que LANÇA (rede caída) vira erro no resultado, como as que
  // devolvem error: dá availability_dependency_error abaixo, nunca um 500.
  const semLancar = <T>(leitura: PromiseLike<T>): Promise<T> =>
    Promise.resolve(leitura).catch((erro: unknown) => ({ data: null, error: erro }) as T);
  const lerOcupacaoExterna = (professionalIds: string[]) =>
    Promise.all([
      (() => {
        const q = supabaseAdmin
          .from("appointment_holds")
          .select("professional_id, starts_at, ends_at")
          .eq("shop_id", shopId)
          .in("professional_id", professionalIds)
          .gt("expires_at", new Date().toISOString())
          .gt("ends_at", dayStart)
          .lt("starts_at", dayEnd);
        // a trava do próprio cliente não esconde o horário dele (held_by é NOT NULL)
        return semLancar(ignorarTravasDe ? q.neq("held_by", ignorarTravasDe) : q);
      })(),
      semLancar(
        supabaseAdmin
          .from("calendar_busy_blocks")
          .select("professional_id, start_time, end_time")
          .in("professional_id", professionalIds)
          .lt("start_time", dayEnd)
          .gt("end_time", dayStart),
      ),
    ]);
  // nunca rejeita (semLancar): uma saída antecipada não deixa rejeição solta
  const ocupacaoAdiantada = professionalId ? lerOcupacaoExterna([professionalId]) : null;

  // Com um serviço, só quem o FAZ (professional_services; sem vínculo nenhum, ninguém), a regra de
  // list_public_booking_professionals e da gravação pública. Sem isso, a Sofia oferecia horário de quem
  // não faz o serviço e a reserva era recusada. A leitura corre junto das outras (nenhuma rodada a mais).
  const filtrarPeloServico = !!serviceId && !qualquerProfissionalDaLoja;
  const [hoursR, prosR, svcsR, apptsR, blocksR, quemFazR] = await Promise.all([
    supabaseAdmin
      .from("business_hours")
      .select("weekday, opens_at, closes_at, break_start, break_end, closed")
      .eq("shop_id", shopId),
    supabaseAdmin.from("professionals").select("id, name").eq("shop_id", shopId).eq("active", true),
    serviceId
      ? supabaseAdmin
          .from("services")
          .select("id, duration_minutes")
          .eq("id", serviceId)
          .eq("shop_id", shopId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null } as const),
    (() => {
      const q = supabaseAdmin
        .from("appointments")
        .select("professional_id, starts_at, ends_at, status")
        .eq("shop_id", shopId)
        .gt("ends_at", dayStart)
        .lt("starts_at", dayEnd)
        .not("status", "in", FILTRO_LIBERA_HORARIO);
      return excludeAppointmentId ? q.neq("id", excludeAppointmentId) : q;
    })(),
    supabaseAdmin
      .from("barber_schedule_blocks")
      .select("professional_id, starts_at, ends_at, reason")
      .eq("shop_id", shopId)
      .gt("ends_at", dayStart)
      .lt("starts_at", dayEnd),
    filtrarPeloServico
      ? supabaseAdmin
          .from("professional_services")
          .select("professional_id")
          .eq("shop_id", shopId)
          .eq("service_id", serviceId)
      : Promise.resolve({ data: null, error: null } as const),
  ]);

  if (
    hoursR.error ||
    prosR.error ||
    svcsR.error ||
    apptsR.error ||
    blocksR.error ||
    quemFazR.error
  ) {
    return { slots: [], notes: ["availability_dependency_error"] };
  }

  const hoursRows = (hoursR.data ?? []) as Array<{
    weekday: number;
    opens_at: string | null;
    closes_at: string | null;
    break_start: string | null;
    break_end: string | null;
    closed: boolean;
  }>;

  if (!hoursRows.some((h) => diaTemExpediente(h))) {
    notes.push("business_hours_not_configured");
    return { slots: [], notes };
  }

  const proRows = (prosR.data ?? []) as Array<{ id: string; name: string }>;
  if (proRows.length === 0) {
    notes.push("no_active_professionals");
    return { slots: [], notes };
  }
  const quemFaz = filtrarPeloServico
    ? new Set(
        ((quemFazR.data ?? []) as Array<{ professional_id: string }>).map((r) => r.professional_id),
      )
    : null;
  const pros = proRows.filter(
    (p) => (!professionalId || p.id === professionalId) && (!quemFaz || quemFaz.has(p.id)),
  );
  if (pros.length === 0) {
    notes.push("professional_not_found");
    return { slots: [], notes };
  }

  // Dia em que a loja fecha (Funcionamento: feriado nacional, feriado da cidade ou
  // do estado, ou "Outro dia fechado"): bloqueio da loja inteira. Os horários já
  // sairiam vazios pelo bloqueio; a nota diz o porquê (sem ela, o bloqueio da loja
  // viraria "o profissional não atende neste dia"). Só vale se o bloqueio cobre o
  // dia local inteiro (a marca sozinha não basta).
  const feriadoFechado = (
    (blocksR.data ?? []) as Array<{
      professional_id: string | null;
      starts_at: string;
      ends_at: string;
      reason?: string | null;
    }>
  ).some(
    (b) =>
      !b.professional_id &&
      dataDoDiaFechado(b.reason) === dateISO &&
      new Date(b.starts_at).getTime() <= dayStartEpoch &&
      new Date(b.ends_at).getTime() >= dayEndEpoch,
  );
  if (feriadoFechado) {
    notes.push("shop_closed_holiday");
    return { slots: [], notes };
  }

  // com profissional pedido, pros é exatamente [professionalId] (filtrado acima)
  const [holdsR, calendarBlocksR] = await (ocupacaoAdiantada ??
    lerOcupacaoExterna(pros.map((professional) => professional.id)));
  if (holdsR.error || calendarBlocksR.error) {
    return { slots: [], notes: ["availability_dependency_error"] };
  }

  const svc = (svcsR && "data" in svcsR ? svcsR.data : null) as { duration_minutes: number } | null;
  const duration = durationMinutes ?? svc?.duration_minutes ?? 30;

  const weekday = diaDaSemana(dateISO);
  const bh = hoursRows.find((h) => h.weekday === weekday);
  if (!diaTemExpediente(bh)) {
    notes.push("shop_closed_this_weekday");
    return { slots: [], notes };
  }

  const dayOpen = zonedLocalEpoch(dateISO, bh.opens_at, timeZone);
  let dayClose = zonedLocalEpoch(dateISO, bh.closes_at, timeZone);
  if (dayOpen !== null && dayClose !== null && dayClose <= dayOpen) {
    dayClose = zonedLocalEpoch(addLocalDays(dateISO, 1), bh.closes_at, timeZone);
  }
  if (dayOpen === null || dayClose === null || dayClose <= dayOpen) {
    notes.push("shop_timezone_invalid");
    return { slots: [], notes };
  }
  let breakRange: [number, number] | null = null;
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
      notes.push("shop_timezone_invalid");
      return { slots: [], notes };
    }
    breakRange = [breakStart, breakEnd];
  }

  const appts = (apptsR.data ?? []) as Array<{
    professional_id: string;
    starts_at: string;
    ends_at: string;
  }>;
  const blocks = (blocksR.data ?? []) as Array<{
    professional_id: string | null;
    starts_at: string;
    ends_at: string;
  }>;
  const holds = (holdsR.data ?? []) as Array<{
    professional_id: string;
    starts_at: string;
    ends_at: string;
  }>;
  const calendarBlocks = (calendarBlocksR.data ?? []) as Array<{
    professional_id: string;
    start_time: string;
    end_time: string;
  }>;

  const stepMs = stepMinutes * 60_000;
  const durationMs = duration * 60_000;
  const out: SlotOut[] = [];
  const ocupados: OcupadoOut[] = [];
  const ausentes: string[] = [];
  const rotulo = (instante: Date) =>
    instante.toLocaleTimeString("pt-BR", { timeZone, hour: "2-digit", minute: "2-digit" });

  for (const p of pros) {
    const busy: Array<[number, number]> = [
      ...appts
        .filter((a) => a.professional_id === p.id)
        .map(
          (a) =>
            [new Date(a.starts_at).getTime(), new Date(a.ends_at).getTime()] as [number, number],
        ),
      ...blocks
        .filter((b) => !b.professional_id || b.professional_id === p.id)
        .map(
          (b) =>
            [new Date(b.starts_at).getTime(), new Date(b.ends_at).getTime()] as [number, number],
        ),
      ...holds
        .filter((hold) => hold.professional_id === p.id)
        .map(
          (hold) =>
            [new Date(hold.starts_at).getTime(), new Date(hold.ends_at).getTime()] as [
              number,
              number,
            ],
        ),
      ...calendarBlocks
        .filter((block) => block.professional_id === p.id)
        .map(
          (block) =>
            [new Date(block.start_time).getTime(), new Date(block.end_time).getTime()] as [
              number,
              number,
            ],
        ),
    ];
    // o intervalo entra só depois: não é horário "ocupado", a loja está parada
    const tomados = [...busy];
    if (breakRange) busy.push([breakRange[0], breakRange[1]]);
    const livresAntes = out.length;

    let cursor = Math.max(dayOpen, Date.now());
    cursor = Math.ceil(cursor / stepMs) * stepMs;

    let added = 0;
    while (cursor + durationMs <= dayClose && added < maxPerProfessional) {
      const slotEnd = cursor + durationMs;
      const conflict =
        busy.some(([bs, be]) => cursor < be && slotEnd > bs) ||
        (somenteNoExpediente && !cabeNoExpediente(hoursRows, cursor, slotEnd, timeZone));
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
    // bloqueio (manual ou da agenda externa) tomando o expediente inteiro não é
    // lotação: o profissional não atende no dia
    const folgas = [
      ...blocks.filter((b) => !b.professional_id || b.professional_id === p.id),
      ...calendarBlocks
        .filter((b) => b.professional_id === p.id)
        .map((b) => ({ starts_at: b.start_time, ends_at: b.end_time })),
    ].map((b) => [Date.parse(b.starts_at), Date.parse(b.ends_at)] as const);
    if (cobreOExpediente(folgas, breakRange, dayOpen, dayClose)) {
      ausentes.push(p.id);
      continue;
    }
    // grade do serviço, alinhada como a dos livres; nunca repete nem cruza um horário livre
    const livres = out
      .slice(livresAntes)
      .map((s) => [Date.parse(s.starts_at), Date.parse(s.ends_at)] as const);
    const cruza = (faixas: ReadonlyArray<readonly [number, number]>, de: number) =>
      faixas.some(([ini, fim]) => de < fim && de + durationMs > ini);
    const passo = Math.max(stepMs, durationMs);
    let mostrados = 0;
    for (
      let t = Math.ceil(dayOpen / stepMs) * stepMs;
      t + durationMs <= dayClose && mostrados < MAX_OCUPADOS_POR_PROFISSIONAL;
      t += passo
    ) {
      if (t < Date.now() || !cruza(tomados, t) || cruza(livres, t)) continue;
      if (breakRange && cruza([breakRange], t)) continue;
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
