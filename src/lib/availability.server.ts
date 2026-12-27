// SERVER-ONLY · Motor único de disponibilidade (fonte única de verdade).
// Consumido por: Sofia (WhatsApp), página pública /agendar, agenda admin.
//
// Duas etapas:
// - LER (este arquivo): busca no banco o dia da loja, em rodadas paralelas.
// - RESOLVER (agenda/motor/resolver-dia.ts): regras puras sobre o dia lido, sem banco.
//
// Regras:
// - Consulta business_hours, appointments e barber_schedule_blocks (inclui feriados fechados).
// - Falha fechado quando uma dependência não responde ou não há horário configurado.
// - Timezone: sempre a configurada na loja; datas YYYY-MM-DD são locais à loja.

import { FILTRO_LIBERA_HORARIO } from "@/lib/estados-agendamento";
import { dataValida } from "@/lib/shop-clock";
import {
  resolverDia,
  triagemDoDia,
  type BloqueioDoDia,
  type ResultadoDoDia,
} from "./agenda/motor/resolver-dia";
import {
  addLocalDays,
  isValidTimeZone,
  zonedLocalEpoch,
  type LinhaExpediente,
} from "./agenda/motor/tempo-da-loja";

export type { SlotOut } from "./agenda/motor/resolver-dia";
export { addLocalDays, cabeNoExpediente, zonedLocalEpoch } from "./agenda/motor/tempo-da-loja";
export type { LinhaExpediente } from "./agenda/motor/tempo-da-loja";

type ComputeOpts = {
  /** Devolve também os horários tomados (só a consulta pública pede). */
  incluirOcupados?: boolean;
  shopId: string;
  /** YYYY-MM-DD */
  dateISO: string;
  /**
   * Duração em minutos, igual para todos os profissionais (remarcação: a gravada no atendimento).
   * Omitida, vale a de cada profissional no serviço e, sem ela, a do serviço; sem serviço, 30.
   */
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
): (ComputeOpts & { durationMinutes: number }) | null {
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

// (jsonb shops.business_hours não é mais lido aqui — a tabela business_hours é
// a única fonte de verdade, populada por seed_default_business_hours em toda
// criação de loja.)

export async function computeShopAvailability(opts: ComputeOpts): Promise<ResultadoDoDia> {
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
  // Do mesmo vínculo sai a duração própria de cada um (20261124003200), quando ninguém a fixou.
  const filtrarPeloServico = !!serviceId && !qualquerProfissionalDaLoja;
  const duracaoPorProfissional = !!serviceId && durationMinutes === undefined;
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
    filtrarPeloServico || duracaoPorProfissional
      ? supabaseAdmin
          .from("professional_services")
          .select("professional_id, duration_minutes")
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

  const expediente = (hoursR.data ?? []) as LinhaExpediente[];
  const bloqueios = (blocksR.data ?? []) as BloqueioDoDia[];
  const vinculos = (quemFazR.data ?? []) as Array<{
    professional_id: string;
    duration_minutes: number | null;
  }>;
  const triagem = triagemDoDia(
    {
      expediente,
      profissionais: (prosR.data ?? []) as Array<{ id: string; name: string }>,
      quemFaz: filtrarPeloServico ? new Set(vinculos.map((v) => v.professional_id)) : null,
      bloqueios,
    },
    { dateISO, professionalId, dayStartEpoch, dayEndEpoch },
  );
  if ("notes" in triagem) {
    return { slots: [], notes: triagem.notes };
  }

  // com profissional pedido, a triagem deixa exatamente [professionalId]
  const [holdsR, calendarBlocksR] = await (ocupacaoAdiantada ??
    lerOcupacaoExterna(triagem.profissionais.map((professional) => professional.id)));
  if (holdsR.error || calendarBlocksR.error) {
    return { slots: [], notes: ["availability_dependency_error"] };
  }

  const svc = (svcsR && "data" in svcsR ? svcsR.data : null) as { duration_minutes: number } | null;
  return resolverDia(
    {
      timeZone,
      expediente,
      profissionais: triagem.profissionais,
      atendimentos: (apptsR.data ?? []) as Array<{
        professional_id: string;
        starts_at: string;
        ends_at: string;
      }>,
      bloqueios,
      reservas: (holdsR.data ?? []) as Array<{
        professional_id: string;
        starts_at: string;
        ends_at: string;
      }>,
      agendaExterna: (calendarBlocksR.data ?? []) as Array<{
        professional_id: string;
        start_time: string;
        end_time: string;
      }>,
      duracoes: duracaoPorProfissional
        ? Object.fromEntries(
            vinculos.flatMap((v) =>
              v.duration_minutes ? [[v.professional_id, v.duration_minutes]] : [],
            ),
          )
        : undefined,
    },
    {
      dateISO,
      duracaoMin: durationMinutes ?? svc?.duration_minutes ?? 30,
      stepMinutes,
      maxPerProfessional,
      somenteNoExpediente,
      incluirOcupados,
    },
    Date.now(),
  );
}
