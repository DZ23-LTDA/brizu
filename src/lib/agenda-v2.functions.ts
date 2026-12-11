import { encerrado } from "@/lib/estados-agendamento";
import { logger } from "@/lib/logger";
// Sprint 3 — Agenda V2: blocks, recurrence, check-in, conflict checking.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { RespostaDesfazerChegada } from "@/lib/agenda-acoes";

// ---------------- Conflict check ----------------

export const checkSlotConflict = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      professionalId: string;
      startsAt: string;
      endsAt: string;
      excludeAppointmentId?: string;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          professionalId: z.string().uuid(),
          startsAt: z.string(),
          endsAt: z.string(),
          excludeAppointmentId: z.string().uuid().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: conflict, error } = await context.supabase.rpc("check_slot_conflict", {
      _shop_id: data.shopId,
      _professional_id: data.professionalId,
      _starts_at: data.startsAt,
      _ends_at: data.endsAt,
      _exclude_appt: data.excludeAppointmentId ?? undefined,
    });
    if (error) throw error;
    return { conflict: Boolean(conflict) };
  });

// ---------------- Schedule blocks ----------------

export const listScheduleBlocks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; from?: string; to?: string }) =>
    z
      .object({
        shopId: z.string().uuid(),
        from: z.string().optional(),
        to: z.string().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("barber_schedule_blocks")
      .select(
        "id, professional_id, starts_at, ends_at, title, reason, professional:professionals(name)",
      )
      .eq("shop_id", data.shopId)
      .order("starts_at", { ascending: true });
    if (data.from) q = q.gte("starts_at", data.from);
    if (data.to) q = q.lte("starts_at", data.to);
    const { data: rows, error } = await q;
    if (error) throw error;
    return rows ?? [];
  });

export const createScheduleBlock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      professionalId?: string;
      startsAt: string;
      endsAt: string;
      title: string;
      reason?: string;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          professionalId: z.string().uuid().optional(),
          startsAt: z.string(),
          endsAt: z.string(),
          title: z.string().min(1).max(100),
          reason: z.string().max(500).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("barber_schedule_blocks").insert({
      shop_id: data.shopId,
      professional_id: data.professionalId ?? null,
      starts_at: data.startsAt,
      ends_at: data.endsAt,
      title: data.title,
      reason: data.reason ?? null,
    });
    if (error) throw error;
    return { ok: true };
  });

export const deleteScheduleBlock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { id: string }) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("barber_schedule_blocks")
      .delete()
      .eq("id", data.id);
    if (error) throw error;
    return { ok: true };
  });

// ---------------- Recurrence (materialize next N occurrences) ----------------

type Freq = "WEEKLY" | "BIWEEKLY" | "MONTHLY";

export const createRecurringAppointments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { parentId: string; freq: Freq; count: number }) =>
    z
      .object({
        parentId: z.string().uuid(),
        freq: z.enum(["WEEKLY", "BIWEEKLY", "MONTHLY"]),
        count: z.number().int().min(1).max(52),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    /*
     * Pela função do banco brizu_criar_recorrencia (migração 20261124001940): antes a
     * marca do pai era um UPDATE pela sessão (falhava calado: `authenticated` só lê
     * appointments) e os filhos eram ligados um a um pelo cliente admin. A função
     * confere quem chama (operadores ou o profissional do atendimento), o plano e o
     * modo leitura, cria cada repetição pelo caminho de book_appointment_admin (choque
     * e bloqueio conferidos lá) e liga pai e filhos NA MESMA transação; uma série só.
     */
    const { data: raw, error } = await context.supabase.rpc("brizu_criar_recorrencia", {
      _parent_id: data.parentId,
      _freq: data.freq,
      _count: data.count,
    });
    if (error) throw new Error("recorrencia_falhou");
    const r = raw as
      | { ok: true; created: number; skipped: Array<{ starts_at: string; reason: string }> }
      | { ok: false; code: string };
    if (!r.ok) {
      // os mesmos erros de antes para quem já tratava (e os novos com o código do banco)
      if (r.code === "NAO_ENCONTRADO") throw new Error("not_authorized");
      if (r.code === "PLANO_SEM_AGENDA") throw new Error("plan_no_agenda");
      throw new Error(r.code);
    }
    const created = r.created;
    const skipped = r.skipped;

    // dados do pai só para o aviso ao motor de vendas (leitura; a sessão lê appointments)
    const { data: parent } = await context.supabase
      .from("appointments")
      .select("shop_id, client_id")
      .eq("id", data.parentId)
      .maybeSingle();
    // PR-028: notify sales engine after recurring bookings (best-effort).
    if (created > 0 && parent?.client_id && parent?.shop_id) {
      try {
        const { attemptOpportunityConversion } =
          await import("@/lib/sofia-sales-hint-persistence.server");
        void attemptOpportunityConversion({
          shopId: parent.shop_id,
          customerId: parent.client_id as string,
          source: "internal_recurrence",
        });
      } catch {
        /* ignore */
      }
    }
    return { ok: true, created, skipped };
  });

// ---------------- QR Check-in ----------------

export const checkInByToken = createServerFn({ method: "POST" })
  .validator((d: { token: string }) => z.object({ token: z.string().min(8).max(64) }).parse(d))
  .handler(async ({ data }) => {
    /*
     * Fluxo PRÉ-AUTENTICAÇÃO: o token de 256 bits é a credencial, então não há
     * sessão para exigir. Os outros três fluxos pré-auth do produto (passkey,
     * OTP, resgate de convite) já limitam tentativas; este era o único sem —
     * força bruta é inviável contra 256 bits, mas cada tentativa custa uma
     * consulta ao banco, e o padrão do produto tem que ser um só.
     */
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/rate-limit.server");
    const ip = getClientIp(getRequest());
    const rl = await checkRateLimit(`checkin:token:${ip}`, 30, 300);
    if (!rl.allowed) throw new Error("Muitas tentativas. Aguarde um instante.");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    /*
     * O check-in é da função do banco brizu_checkin_por_token (migração
     * 20261124001920): acha o atendimento pelo token, trava a linha, só aceita
     * atendimento em aberto e grava o histórico. Antes este UPDATE punha
     * 'confirmed' sem olhar o status e ressuscitava atendimento cancelado ou
     * concluído; e o atendimento marcado como falta só volta pelo desfazer da
     * gerência (EM_FALTA). A resposta e o aviso usam SÓ o atendimento que a função
     * travou (appointment_id devolvido), não uma leitura feita antes pelo token
     * (achado do Codex: token trocado no meio apontaria outro atendimento).
     */
    const { data: raw, error: ciErr } = await supabaseAdmin.rpc("brizu_checkin_por_token", {
      _token: data.token,
    });
    if (ciErr) throw new Error("Não foi possível registrar o check-in. Tente de novo.");
    const r = raw as
      | {
          ok: true;
          ja_feito: boolean;
          appointment_id: string;
          shop_id: string;
          starts_at: string;
        }
      | { ok: false; code: "NAO_ENCONTRADO" | "EM_FALTA" | "ENCERRADO" | "FORA_DO_HORARIO" };
    if (!r.ok) {
      return {
        ok: false as const,
        error:
          r.code === "EM_FALTA"
            ? ("em_falta" as const)
            : r.code === "ENCERRADO"
              ? ("encerrado" as const)
              : // chegada nova só de 30 min antes do início até o fim previsto
                // (migração 20261124001950)
                r.code === "FORA_DO_HORARIO"
                ? ("fora_do_horario" as const)
                : ("not_found" as const),
      };
    }
    // a chegada JÁ foi gravada; loja e horário vêm da própria função (atendimento
    // travado). Só os NOMES dependem desta leitura: se falhar, a página mostra a
    // confirmação sem eles e o aviso à loja sai mesmo assim (rodadas 4 e 6)
    const { data: apt, error } = await supabaseAdmin
      .from("appointments")
      .select("clients(name), services(name)")
      .eq("id", r.appointment_id)
      .maybeSingle();
    if (error || !apt) logger.warn("[checkin] chegada gravada, mas a leitura dos nomes falhou");
    const nomes = (apt ?? null) as {
      clients: { name: string } | null;
      services: { name: string } | null;
    } | null;
    /*
     * Vitrine isolada (G1b): a página do check-in mostra a identidade DESTA loja
     * (nome, endereço da página e telefone comercial), nunca o diretório. Leitura
     * própria pelo shop_id que a função do banco devolveu (o do atendimento
     * travado), independente da leitura dos nomes: se esta falhar, a página ainda
     * mostra a loja; se a da loja falhar, a chegada segue confirmada.
     */
    const { data: lojaLida, error: erroLoja } = await supabaseAdmin
      .from("shops")
      .select("name, slug, phone")
      .eq("id", r.shop_id)
      .maybeSingle();
    if (erroLoja || !lojaLida)
      logger.warn("[checkin] chegada gravada, mas a leitura da loja falhou");
    const loja = (lojaLida ?? null) as {
      name: string | null;
      slug: string | null;
      phone: string | null;
    } | null;
    const dadosDoAtendimento = {
      clientName: nomes?.clients?.name ?? "",
      serviceName: nomes?.services?.name ?? "",
      shopName: loja?.name ?? "",
      shopSlug: loja?.slug ?? null,
      shopPhone: loja?.phone ?? null,
      startsAt: r.starts_at,
    };
    if (r.ja_feito) {
      return { ok: true as const, already: true, appointment: dadosDoAtendimento };
    }

    // Fire-and-forget: notifica n8n. Nunca quebra o check-in do cliente.
    const n8nUrl = process.env.N8N_CHECKIN_WEBHOOK_URL;
    if (n8nUrl) {
      fetch(n8nUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-secret": process.env.N8N_WEBHOOK_SECRET ?? "",
        },
        body: JSON.stringify({
          event: "checkin.confirmed",
          shop_id: r.shop_id,
          appointment_id: r.appointment_id,
          client_name: dadosDoAtendimento.clientName,
          service_name: dadosDoAtendimento.serviceName,
          starts_at: r.starts_at,
          checked_in_at: new Date().toISOString(),
        }),
      }).catch((err) => {
        logger.error("[checkin] falha ao notificar n8n:", err);
      });
    }

    return { ok: true as const, already: false, appointment: dadosDoAtendimento };
  });

/**
 * Check-in pela equipe (Operação de Hoje). Pela função do banco
 * brizu_checkin_atendimento (migração 20261124001920): operadores da loja ou o
 * profissional do atendimento; só atendimento em aberto; grava o histórico. O
 * UPDATE direto pelo navegador falhava ("permission denied": authenticated só lê
 * appointments).
 */
export const checkInPelaEquipe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; appointmentId: string }) =>
    z.object({ shopId: z.string().uuid(), appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    // o atendimento é desta loja (a função confere quem chama; aqui, a loja da tela)
    const { data: apt, error } = await context.supabase
      .from("appointments")
      .select("id")
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (error) throw new Error("Não foi possível conferir o atendimento.");
    if (!apt) return { ok: false as const, code: "NAO_ENCONTRADO" as const };
    const { data: raw, error: ciErr } = await context.supabase.rpc("brizu_checkin_atendimento", {
      _appointment_id: data.appointmentId,
    });
    if (ciErr) throw new Error("Não foi possível registrar a chegada.");
    return raw as
      | { ok: true; ja_feito: boolean }
      | {
          ok: false;
          code: "NAO_ENCONTRADO" | "EM_FALTA" | "ENCERRADO" | "SEM_SESSAO" | "LOJA_SOMENTE_LEITURA";
        };
  });

/**
 * Desfazer uma chegada registrada por engano (Agenda). Pela função do banco
 * brizu_desfazer_chegada (migração 20261124001950): só a dona ou a gerência, com
 * motivo; o atendimento volta a poder virar falta; grava quem, quando e por quê.
 */
export const desfazerChegada = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string; motivo: string }) =>
    z.object({ appointmentId: z.string().uuid(), motivo: z.string().max(500) }).parse(d),
  )
  .handler(async ({ data, context }): Promise<RespostaDesfazerChegada> => {
    const { data: raw, error } = await context.supabase.rpc("brizu_desfazer_chegada", {
      _appointment_id: data.appointmentId,
      _motivo: data.motivo,
    });
    if (error) throw new Error("Não foi possível desfazer a chegada.");
    if (!raw) throw new Error("Não foi possível desfazer a chegada.");
    return raw as RespostaDesfazerChegada;
  });

// ---------------- Cancelamento pelo cliente (link do token) ----------------

/**
 * O cliente cancela o proprio agendamento pelo mesmo link do check-in.
 *
 * O RPC `cancel_appointment` ja autoriza "o proprio cliente", mas nao havia
 * nenhuma tela que o chamasse -- o §4 do Goal (passo 11, "cancelar") nao
 * fechava. O token de 256 bits e a credencial, como no check-in.
 */
export const cancelByToken = createServerFn({ method: "POST" })
  .validator((d: { token: string; reason?: string }) =>
    z.object({ token: z.string().min(8).max(64), reason: z.string().max(500).optional() }).parse(d),
  )
  .handler(async ({ data }) => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/rate-limit.server");
    const ip = getClientIp(getRequest());
    const rl = await checkRateLimit(`cancel:token:${ip}`, 20, 300);
    if (!rl.allowed) throw new Error("Muitas tentativas. Aguarde um instante.");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: apt, error } = await supabaseAdmin
      .from("appointments")
      .select("id, status, starts_at")
      .eq("check_in_token", data.token)
      .single();
    if (error || !apt) return { ok: false as const, error: "not_found" };

    // Ja cancelado/concluido: responde ok para a tela nao assustar o cliente.
    // ATENCAO ao spelling: o enum do banco usa "canceled" (um L), nao
    // "cancelled" -- errar isso e erro de tipo, nao de runtime.
    if (apt.status === "canceled") {
      return { ok: true as const, already: true, status: apt.status };
    }
    // concluído ou falta: não há o que cancelar — nunca mostrar "cancelado"
    if (encerrado(apt.status)) return { ok: false as const, error: "already_closed" };

    // O RPC roda com service role de proposito: a autorizacao por token ja foi
    // feita acima (o token e a credencial), e assim ele nao depende de claims.
    const { data: rpc, error: rpcErr } = await supabaseAdmin.rpc("cancel_appointment", {
      _appointment_id: apt.id,
      _reason: data.reason ?? "Cancelado pelo cliente pelo link do agendamento",
    });
    if (rpcErr) throw rpcErr;
    const row = (Array.isArray(rpc) ? rpc[0] : rpc) as { ok?: boolean; error?: string } | null;
    // resultado vazio do RPC não é sucesso
    if (!row) return { ok: false as const, error: "cancel_failed" };
    if (row.ok === false) return { ok: false as const, error: row.error ?? "cancel_failed" };
    if (row?.error === "already_canceled") {
      return { ok: true as const, already: true, status: "canceled" as const };
    }

    const n8nUrl = process.env.N8N_CHECKIN_WEBHOOK_URL;
    if (n8nUrl) {
      fetch(n8nUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-secret": process.env.N8N_WEBHOOK_SECRET ?? "",
        },
        body: JSON.stringify({
          event: "appointment.cancelled_by_client",
          appointment_id: apt.id,
          starts_at: apt.starts_at,
          reason: data.reason ?? null,
        }),
      }).catch((err) => {
        logger.error("[cancel] falha ao notificar n8n:", err);
      });
    }

    return { ok: true as const, already: false, status: "canceled" as const };
  });
