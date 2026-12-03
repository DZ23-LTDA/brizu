import { DEFAULT_TZ } from "@/lib/datetime";
import { logger } from "@/lib/logger";
// Sprint 2 — Revenue Protection Engine
// Server functions for no-show charging, cancellation policy, and waiting list.
// Reuses existing infra: appointments, clients, services, shops,
// barber_no_show_events, barber_cancellation_policies, barber_waiting_list,
// and the DZ23 Connect WhatsApp hub (whatsapp-hub.server).

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function loadAdmin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

async function loadHub() {
  return await import("./whatsapp-hub.server");
}

function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return digits.length <= 11 ? `55${digits}` : digits;
}

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: DEFAULT_TZ,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ---------------- Cancellation Policy ----------------

export const getCancellationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row } = await context.supabase
      .from("barber_cancellation_policies")
      .select("*")
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (row) return row;
    // create default if missing
    const { data: created, error } = await context.supabase
      .from("barber_cancellation_policies")
      .insert({ shop_id: data.shopId })
      .select("*")
      .single();
    if (error) throw error;
    return created;
  });

export const updateCancellationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      freeWindowHours: number;
      partialWindowHours: number;
      partialPercent: number;
      noShowPercent: number;
      enabled: boolean;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          freeWindowHours: z.number().int().min(0).max(720),
          partialWindowHours: z.number().int().min(0).max(720),
          partialPercent: z.number().int().min(0).max(100),
          noShowPercent: z.number().int().min(0).max(100),
          enabled: z.boolean(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("barber_cancellation_policies").upsert(
      {
        shop_id: data.shopId,
        free_window_hours: data.freeWindowHours,
        partial_window_hours: data.partialWindowHours,
        partial_percent: data.partialPercent,
        no_show_percent: data.noShowPercent,
        enabled: data.enabled,
      },
      { onConflict: "shop_id" },
    );
    if (error) throw error;
    return { ok: true };
  });

// ---------------- Apply policy on cancel / no-show ----------------

function chargePercentFor(
  hoursUntil: number,
  policy: {
    free_window_hours: number;
    partial_window_hours: number;
    partial_percent: number;
  },
): number {
  if (hoursUntil >= policy.free_window_hours) return 0;
  if (hoursUntil >= policy.partial_window_hours) return policy.partial_percent;
  return policy.partial_percent; // inside partial window
}

/**
 * Quanto uma falta cobra: o preço do atendimento (reais) × `no_show_percent` da política
 * da loja, se a política estiver ligada. Uma regra só, usada pelo `recordNoShow` (que é
 * quem DECIDE e grava o valor) e pela prévia da tela (que só informa).
 */
export function valorDaFalta(
  precoDoAtendimento: number | string | null | undefined,
  politica: { no_show_percent: number | null; enabled: boolean | null } | null | undefined,
): { percent: number; amount: number } {
  const percent = politica?.enabled ? Number(politica.no_show_percent ?? 0) : 0;
  const price = Number(precoDoAtendimento ?? 0);
  // CRITÉRIO (decisão do orquestrador, 2026-12-02): arredondamento comercial em
  // centavos inteiros, meio centavo para CIMA (Math.round de valor positivo).
  // `(33.33 * 50 / 100).toFixed(2)` dava 16.66 (ponto flutuante perdia o meio
  // centavo); arredondar centavos dá 16.67.
  const precoEmCentavos = Math.round(price * 100);
  const cobrancaEmCentavos = Math.round((precoEmCentavos * percent) / 100);
  return { percent, amount: cobrancaEmCentavos / 100 };
}

/**
 * Prévia da falta para a confirmação na tela: SÓ LEITURA e só informativa. O valor
 * cobrado continua sendo calculado e gravado no servidor pelo `recordNoShow`; nada do que
 * a tela mostra (ou manda) entra no evento de cobrança.
 */
export const previaDaFalta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; appointmentId: string }) =>
    z.object({ shopId: z.string().uuid(), appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const { data: apt, error: aptErr } = await admin
      .from("appointments")
      .select("id, shop_id, price")
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (aptErr) throw new Error("Não foi possível ler o atendimento.");
    if (!apt) return { ok: false as const, code: "NOT_FOUND" as const };

    // mesma conferência do recordNoShow: só membro da loja do atendimento
    const { data: isMember, error: memberErr } = await context.supabase.rpc("is_shop_member", {
      _shop_id: apt.shop_id,
      _user_id: context.userId,
    });
    if (memberErr) throw new Error("Não foi possível conferir o acesso.");
    if (!isMember) return { ok: false as const, code: "NOT_FOUND" as const };

    const [{ data: policy, error: polErr }, { data: jaExiste, error: evtErr }] = await Promise.all([
      admin
        .from("barber_cancellation_policies")
        .select("no_show_percent, enabled")
        .eq("shop_id", apt.shop_id)
        .maybeSingle(),
      admin
        .from("barber_no_show_events")
        .select("id, desfeita_em")
        .eq("appointment_id", apt.id)
        .maybeSingle(),
    ]);
    if (polErr || evtErr) throw new Error("Não foi possível ler a política de faltas.");

    const { percent, amount } = valorDaFalta(apt.price, policy);
    return {
      ok: true as const,
      percent,
      amount,
      precoDoAtendimento: Number(apt.price ?? 0),
      // falta desfeita não conta: marcar de novo reabre a cobrança
      jaRegistrada: Boolean(jaExiste && !jaExiste.desfeita_em),
    };
  });

/** Até quantos dias para trás a varredura de faltas sem registro olha. */
export const JANELA_FALTAS_SEM_REGISTRO_DIAS = 60;
const MAX_FALTAS_VARRIDAS = 500;

/**
 * Faltas SEM registro de cobrança na LOJA (não só no dia/visão da tela): atendimentos em
 * `no_show` dos últimos `JANELA_FALTAS_SEM_REGISTRO_DIAS` dias que não têm linha em
 * `barber_no_show_events`. SÓ LEITURA. Existe porque o registro é o passo 2 da falta: se
 * ele falhar e a página recarregar, o aviso em memória some; esta varredura independe da
 * grade carregada (dia não revisitado, carga da grade que falhou) e mantém a pendência
 * visível até alguém registrar. Sem acesso à loja: `{ ok: false }` (não é erro de rede).
 */
export const faltasSemRegistro = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: isMember, error: memberErr } = await context.supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (memberErr) throw new Error("Não foi possível conferir o acesso.");
    if (!isMember) return { ok: false as const, code: "SEM_ACESSO" as const };

    const desde = new Date(Date.now() - JANELA_FALTAS_SEM_REGISTRO_DIAS * 86_400_000);
    const admin = await loadAdmin();
    const { data: faltas, error: aptErr } = await admin
      .from("appointments")
      .select("id, starts_at, client:clients(name)")
      .eq("shop_id", data.shopId)
      .eq("status", "no_show")
      .gte("starts_at", desde.toISOString())
      .order("starts_at", { ascending: false })
      // teto + 1: sobrar uma linha é o que prova que há mais (500 exatas não é truncado)
      .limit(MAX_FALTAS_VARRIDAS + 1);
    if (aptErr) throw new Error("Não foi possível ler os atendimentos.");
    const lidas = (faltas ?? []) as Array<{
      id: string;
      starts_at: string;
      client: { name: string | null } | null;
    }>;
    const truncado = lidas.length > MAX_FALTAS_VARRIDAS;
    const lista = lidas.slice(0, MAX_FALTAS_VARRIDAS);
    if (lista.length === 0) return { ok: true as const, faltas: [], truncado: false };

    // em lotes: o filtro .in vai na URL, e 500 uuids passam do limite comum de proxy
    const registradas = new Set<string>();
    const ids = lista.map((f) => f.id);
    for (let i = 0; i < ids.length; i += 100) {
      const { data: eventos, error: evtErr } = await admin
        .from("barber_no_show_events")
        .select("appointment_id")
        .in("appointment_id", ids.slice(i, i + 100))
        // evento desfeito não é registro: falta marcada de novo depois de desfeita aparece
        .is("desfeita_em", null);
      if (evtErr) throw new Error("Não foi possível ler os registros de falta.");
      for (const e of eventos ?? []) registradas.add(e.appointment_id as string);
    }
    return {
      ok: true as const,
      faltas: lista
        .filter((f) => !registradas.has(f.id))
        .map((f) => ({ id: f.id, starts_at: f.starts_at, cliente: f.client?.name ?? null })),
      // passou do teto: há faltas mais antigas da janela que não foram conferidas
      truncado,
    };
  });

export type RespostaDesfazerFalta =
  | { ok: true; ja_desfeita: boolean; status?: string; tinha_registro?: boolean }
  | {
      ok: false;
      code:
        | "SEM_SESSAO"
        | "MOTIVO_OBRIGATORIO"
        | "NAO_ENCONTRADO"
        | "NAO_ESTA_EM_FALTA"
        | "COBRANCA_EM_ANDAMENTO"
        | "HORARIO_OCUPADO"
        | "STATUS_ANTERIOR_ENCERRADO"
        | "ORIGEM_DESCONHECIDA";
    };

/**
 * Desfazer uma falta marcada por engano. Toda a regra está no banco
 * (`brizu_desfazer_falta`, migração 20261124001880): só dona/gerência da loja do
 * atendimento (auth.uid() da SESSÃO do usuário, por isso a chamada usa
 * `context.supabase` e não o cliente admin), só antes da cobrança, motivo
 * obrigatório, tudo numa transação. Aqui só valida a entrada.
 */
export const desfazerFalta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string; motivo: string }) =>
    z
      .object({
        appointmentId: z.string().uuid(),
        motivo: z.string().trim().min(3).max(500),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<RespostaDesfazerFalta> => {
    const { data: r, error } = await context.supabase.rpc("brizu_desfazer_falta", {
      _appointment_id: data.appointmentId,
      _motivo: data.motivo,
    });
    if (error) throw new Error("Não foi possível desfazer a falta.");
    return r as RespostaDesfazerFalta;
  });

export const recordNoShow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string; reason?: string }) =>
    z
      .object({
        appointmentId: z.string().uuid(),
        reason: z.string().max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const { data: apt, error: aptErr } = await admin
      .from("appointments")
      .select("id, shop_id")
      .eq("id", data.appointmentId)
      .single();
    if (aptErr || !apt) throw new Error("appointment not found");

    // SECURITY: caller must be a member of the appointment's shop before any
    // admin write — otherwise any authenticated user could fabricate no-show
    // events and inflate any client's reliability counter.
    const { data: isMember, error: memberErr } = await context.supabase.rpc("is_shop_member", {
      _shop_id: apt.shop_id,
      _user_id: context.userId,
    });
    if (memberErr) throw new Error("Não foi possível conferir o acesso.");
    if (!isMember) throw new Error("forbidden");

    // Valor decidido AQUI (servidor), com a mesma regra da prévia; a tela não manda valor.
    // O banco confere, com a trava, que o preço e a política ainda são os lidos aqui
    // (compara-e-troca); se mudaram no meio, responde VALOR_MUDOU e relemos (até 3 vezes).
    for (let tentativa = 1; tentativa <= 3; tentativa++) {
      const resposta = await tentarGravarFalta(admin, apt.id, apt.shop_id, data.reason);
      if (resposta !== "VALOR_MUDOU") return resposta;
    }
    throw new Error("O valor da falta mudou durante o registro. Tente de novo.");
  });

/** Uma tentativa de gravar a falta: lê preço e política, calcula e manda ao banco. */
async function tentarGravarFalta(
  admin: Awaited<ReturnType<typeof loadAdmin>>,
  appointmentId: string,
  shopId: string,
  reason: string | undefined,
) {
  // bloco mantido para o diff ficar legível (o corpo é o do antigo recordNoShow)
  {
    const { data: apt, error: aptErr } = await admin
      .from("appointments")
      .select("id, price")
      .eq("id", appointmentId)
      .single();
    if (aptErr || !apt) throw new Error("appointment not found");

    // Erro ao ler a política NÃO pode virar "sem política": isso gravaria uma falta de
    // valor zero e a cobrança se perderia calada. Falha aqui volta como erro (a tela
    // mantém o aviso com "Registrar de novo") e nada é gravado.
    const { data: policy, error: polErr } = await admin
      .from("barber_cancellation_policies")
      .select("no_show_percent, enabled")
      .eq("shop_id", shopId)
      .maybeSingle();
    if (polErr) throw new Error("Não foi possível ler a política de faltas.");

    const price = Number(apt.price ?? 0);
    const { percent, amount } = valorDaFalta(apt.price, policy);
    const data = { reason };

    /*
     * A gravação é do BANCO (brizu_gravar_evento_de_falta, migração 20261124001880), com
     * o atendimento e o evento travados (FOR UPDATE, mesma ordem do desfazer). Lá:
     *  - NO_SHOW_DOUBLE_CHARGE=0: falta já registrada devolve o evento e o valor GRAVADO
     *    (retry, duplo clique, outra pessoa), nunca um segundo evento cobrável;
     *  - só grava para atendimento que ESTÁ em falta, lido com a trava: um desfazer no
     *    meio não deixa cobrança para atendimento já restaurado (achado do Codex);
     *  - falta desfeita e marcada de novo reabre a mesma linha com o valor de agora.
     * O valor chega pronto daqui (regra única com a prévia); a tela não manda valor.
     * clients.total_no_shows NÃO é somado: o gatilho trg_appt_reliability recalcula o
     * contador pelos status (somar +1 à mão contava a falta em dobro).
     */
    const { data: gravado, error: gravErr } = await admin.rpc("brizu_gravar_evento_de_falta", {
      _appointment_id: apt.id,
      _service_value: price,
      _charge_percent: percent,
      _charge_amount: amount,
      _reason: data.reason ?? undefined,
    });
    if (gravErr) throw new Error("Não foi possível registrar a falta.");
    const r = gravado as
      | {
          ok: true;
          event_id: string;
          ja_registrada: boolean;
          charge_amount: number | string;
          charge_percent: number | string;
        }
      | { ok: false; code: "NAO_ESTA_EM_FALTA" | "NAO_ENCONTRADO" | "VALOR_MUDOU" };
    if (!r.ok) {
      // preço ou política mudou entre a leitura e a trava: quem chamou relê e tenta de novo
      if (r.code === "VALOR_MUDOU") return "VALOR_MUDOU" as const;
      // Recusa PERMANENTE (não é rede): resposta com código, para a tela não oferecer
      // "tentar de novo" que nunca vai passar. Fica no log (só id e código, sem dado pessoal).
      logger.warn("[revenue-protection] registro de falta recusado", {
        appointmentId: apt.id,
        code: r.code,
      });
      if (r.code === "NAO_ENCONTRADO") throw new Error("appointment not found");
      return { ok: false as const, code: "NAO_ESTA_EM_FALTA" as const };
    }
    return {
      ok: true as const,
      eventId: r.event_id,
      chargeAmount: Number(r.charge_amount),
      chargePercent: Number(r.charge_percent),
      ...(r.ja_registrada ? { alreadyRegistered: true as const } : {}),
    };
  }
}

export const applyCancellationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string }) =>
    z.object({ appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const { data: apt, error } = await admin
      .from("appointments")
      .select("id, shop_id, starts_at, price")
      .eq("id", data.appointmentId)
      .single();
    if (error || !apt) throw new Error("appointment not found");

    // SECURITY: caller must be a member of the appointment's shop — without
    // this check any authenticated user could probe arbitrary appointment
    // prices and timestamps by UUID.
    const { data: isMember } = await context.supabase.rpc("is_shop_member", {
      _shop_id: apt.shop_id,
      _user_id: context.userId,
    });
    if (!isMember) throw new Error("forbidden");

    const { data: policy } = await admin
      .from("barber_cancellation_policies")
      .select("*")
      .eq("shop_id", apt.shop_id)
      .maybeSingle();

    if (!policy || !policy.enabled) {
      return { ok: true, percent: 0, amount: 0, tier: "free" as const };
    }

    const hoursUntil = (new Date(apt.starts_at).getTime() - Date.now()) / 3_600_000;
    const percent = chargePercentFor(hoursUntil, policy);
    const price = Number(apt.price ?? 0);
    const amount = Number(((price * percent) / 100).toFixed(2));

    const tier =
      hoursUntil >= policy.free_window_hours
        ? "free"
        : hoursUntil >= policy.partial_window_hours
          ? "partial"
          : "partial";

    return { ok: true, percent, amount, tier, hoursUntil: Math.round(hoursUntil) };
  });

// ---------------- Waiting List ----------------

export const listWaitingList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("barber_waiting_list")
      .select(
        "id, status, window_start, window_end, offered_at, notes, client:clients(name, phone), service:services(name), professional:professionals(name)",
      )
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    return rows ?? [];
  });

export const addToWaitingList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      serviceId?: string;
      professionalId?: string;
      windowStart: string;
      windowEnd: string;
      notes?: string;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          clientId: z.string().uuid(),
          serviceId: z.string().uuid().optional(),
          professionalId: z.string().uuid().optional(),
          windowStart: z.string(),
          windowEnd: z.string(),
          notes: z.string().max(500).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("barber_waiting_list").insert({
      shop_id: data.shopId,
      client_id: data.clientId,
      service_id: data.serviceId ?? null,
      professional_id: data.professionalId ?? null,
      window_start: data.windowStart,
      window_end: data.windowEnd,
      notes: data.notes ?? null,
    });
    if (error) throw error;
    return { ok: true };
  });

// Called when a slot opens (cancellation). Offers it to matching candidates via WhatsApp.
export const offerSlotToWaitingList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      slotStart: string;
      slotEnd: string;
      serviceId?: string;
      professionalId?: string;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          slotStart: z.string(),
          slotEnd: z.string(),
          serviceId: z.string().uuid().optional(),
          professionalId: z.string().uuid().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    // SECURITY: only members of the target shop may trigger WhatsApp blasts
    // to that shop's waiting list. Without this gate any authenticated user
    // could burn the Evolution credits of any shop by guessing shop UUIDs.
    const { data: isMember } = await context.supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (!isMember) throw new Error("forbidden");

    // a mesma regra da fila (reserva atômica, sem oferta duplicada)
    const { oferecerVagaParaListaDeEspera } = await import("@/lib/lista-espera.server");
    const { offered } = await oferecerVagaParaListaDeEspera(data);
    return { offered };
  });

// ---------------- Dashboard metrics ----------------

export const revenueProtectionMetrics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; days?: number }) =>
    z
      .object({ shopId: z.string().uuid(), days: z.number().int().min(1).max(365).optional() })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const days = data.days ?? 30;
    const since = new Date(Date.now() - days * 86_400_000).toISOString();

    const [{ data: appts }, { data: events }] = await Promise.all([
      context.supabase
        .from("appointments")
        .select("status")
        .eq("shop_id", data.shopId)
        .gte("starts_at", since),
      context.supabase
        .from("barber_no_show_events")
        .select("charge_amount, charge_status")
        .eq("shop_id", data.shopId)
        .gte("created_at", since),
    ]);

    const total = appts?.length ?? 0;
    const noShows = appts?.filter((a) => a.status === "no_show").length ?? 0;
    const completed = appts?.filter((a) => a.status === "completed").length ?? 0;
    const noShowRate = total > 0 ? (noShows / total) * 100 : 0;
    const showRate = total > 0 ? (completed / total) * 100 : 0;
    const protectedRevenue = events?.reduce((s, e) => s + Number(e.charge_amount ?? 0), 0) ?? 0;
    const recoveredRevenue =
      events
        ?.filter((e) => e.charge_status === "paid")
        .reduce((s, e) => s + Number(e.charge_amount ?? 0), 0) ?? 0;

    return {
      total,
      noShows,
      completed,
      noShowRate: Number(noShowRate.toFixed(1)),
      showRate: Number(showRate.toFixed(1)),
      protectedRevenue,
      recoveredRevenue,
    };
  });
