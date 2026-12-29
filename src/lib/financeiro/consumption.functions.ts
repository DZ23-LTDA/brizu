import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  requireSupabaseAuth,
  requireSupabaseAuthOuSuporte,
} from "@/integrations/supabase/auth-middleware";
import type { Devolucao, SituacaoDaDevolucao } from "@/lib/financeiro/devolver-no-cancelamento";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";
import { diaNaLoja, hojeNaLoja, relogioDaLoja } from "@/lib/shop-clock";

// ============================================================
// Consumption (§29): ServiceConsumptionTemplate + ActualConsumption.
// Unidades decimais ml/g/kg/l. Expected ≠ Actual sempre preservado.
// Atendimento concluído dispara consumo real via RPC transacional
// (apply_consumption_for_appointment) — balance nunca do frontend.
// ============================================================

const uuid = z.string().uuid();

type CompletionRpcRow = {
  appointment_id: string;
  consumptions_created: number;
  stock_movements_created: number;
  idempotent_hit: boolean;
};

const APPOINTMENT_STATUSES = ["pending", "confirmed", "completed", "canceled", "no_show"] as const;

function knownConsumptionError(message: string) {
  if (message.includes("preco_a_confirmar")) return "PRICE_TO_CONFIRM" as const;
  if (message.includes("appointment_day_not_reached")) return "DAY_NOT_REACHED" as const;
  if (message.includes("insufficient_stock")) return "INSUFFICIENT_STOCK" as const;
  if (message.includes("legacy_completed_without_consumption")) return "LEGACY_COMPLETED" as const;
  if (message.includes("invalid_appointment_state")) return "INVALID_STATE" as const;
  if (message.includes("appointment_not_found")) return "NOT_FOUND" as const;
  if (message.includes("invalid_template_items")) return "INVALID_TEMPLATE_ITEMS" as const;
  if (message.includes("service_not_found")) return "SERVICE_NOT_FOUND" as const;
  return null;
}

/**
 * Sobrou comanda aberta do atendimento cancelado ou em falta? O banco cancela junto a que só tem o
 * serviço dele; com outros itens ela fica (20261124003149). É só um aviso: a falha aqui não desfaz nem
 * esconde o que já foi gravado.
 */
async function temComandaAberta(sessao: SupabaseClient<Database>, appointmentId: string) {
  const { data, error } = await sessao
    .from("comandas")
    .select("id")
    .eq("appointment_id", appointmentId)
    .eq("status", "open")
    .limit(1);
  if (error) {
    logger.error("[comandas] conferir a comanda do cancelado falhou", error, { appointmentId });
    return false;
  }
  return (data ?? []).length > 0;
}

/** Lista templates de consumo esperado por serviço (fonte do Expected). */
export const listConsumptionTemplates = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuthOuSuporte])
  .validator((d: { shopId: string; serviceId?: string; includeInactive?: boolean }) =>
    z
      .object({ shopId: uuid, serviceId: uuid.optional(), includeInactive: z.boolean().optional() })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory",
      { _shop_id: data.shopId },
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    let q = context.supabase
      .from("service_consumption_templates")
      .select("id, service_id, product_id, expected_quantity, unit, active, updated_at")
      .eq("shop_id", data.shopId)
      .order("updated_at", { ascending: false });
    if (data.serviceId) q = q.eq("service_id", data.serviceId);
    if (!data.includeInactive) q = q.eq("active", true);
    const { data: rows, error } = await q;
    if (error) throw error;
    return { templates: rows ?? [] };
  });

/** Substitui toda a ficha técnica do serviço sob um único lock no banco. */
export const replaceConsumptionTemplates = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      serviceId: string;
      items: Array<{ productId: string; expectedQuantity: number }>;
    }) =>
      z
        .object({
          shopId: uuid,
          serviceId: uuid,
          items: z
            .array(
              z.object({
                productId: uuid,
                expectedQuantity: z.number().gt(0).max(1_000_000),
              }),
            )
            .max(200),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory",
      { _shop_id: data.shopId },
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    const { data: service, error: serviceError } = await context.supabase
      .from("services")
      .select("id")
      .eq("id", data.serviceId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (serviceError) throw serviceError;
    if (!service) return { ok: false as const, code: "SERVICE_NOT_FOUND" as const };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: count, error } = await supabaseAdmin.rpc(
      "replace_service_consumption_templates",
      {
        _shop_id: data.shopId,
        _service_id: data.serviceId,
        _items: data.items.map((item) => ({
          product_id: item.productId,
          expected_quantity: item.expectedQuantity,
        })),
      },
    );
    if (error) {
      const code = knownConsumptionError(error.message ?? "");
      if (code) return { ok: false as const, code };
      throw error;
    }
    return { ok: true as const, code: "TEMPLATES_REPLACED" as const, count: Number(count ?? 0) };
  });

/**
 * Fixa o valor final de um serviço "a partir de" ou "a combinar", para o atendimento poder ser
 * concluído. O banco decide com a sessão de quem pede: a equipe da agenda ou o profissional do
 * próprio atendimento, nunca abaixo do anunciado (brizu_confirmar_preco_do_atendimento).
 */
export const confirmarPrecoDoAtendimento = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; appointmentId: string; preco: number }) =>
    z.object({ shopId: uuid, appointmentId: uuid, preco: z.number().min(0) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    // o atendimento é da loja aberta na tela (a RLS de quem pede decide se ele o vê)
    const { data: atendimento, error: erroDaLeitura } = await context.supabase
      .from("appointments")
      .select("id")
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (erroDaLeitura) throw erroDaLeitura;
    if (!atendimento) return { ok: false as const, code: "NAO_ENCONTRADO", preco: null };
    const { data: bruto, error } = await context.supabase.rpc(
      "brizu_confirmar_preco_do_atendimento",
      { _appointment_id: data.appointmentId, _preco: data.preco },
    );
    if (error) throw error;
    const r = bruto as { ok: boolean; code?: string; preco?: number };
    return r.ok
      ? { ok: true as const }
      : { ok: false as const, code: r.code ?? "", preco: r.preco ?? null };
  });

/** Único contrato de mudança de status usado pela Agenda e Operação de Hoje. */
export const setAppointmentStatusServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      appointmentId: string;
      status: string;
      devolver?: Devolucao;
      adiantar?: boolean;
    }) =>
      z
        .object({
          shopId: uuid,
          appointmentId: uuid,
          status: z.enum(APPOINTMENT_STATUSES),
          // "Cancelar e devolver": o pagamento e o valor que a dona leu
          devolver: z
            .object({ pagamentoId: uuid, saldoCentavos: z.number().int().positive() })
            .optional(),
          // quem opera a agenda leu o aviso e conclui antes do dia do atendimento
          adiantar: z.boolean().optional(),
        })
        .refine((v) => !v.devolver || v.status === "canceled", "devolver só ao cancelar")
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: appointment, error: appointmentError } = await context.supabase
      .from("appointments")
      .select("id, shop_id, starts_at, shops(timezone)")
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (appointmentError) throw appointmentError;
    if (!appointment) return { ok: false as const, code: "NOT_FOUND" as const };

    // cancelar passa pelo RPC atômico (trava a linha; só pending/confirmed
    // cancelam; concluído ou falta não são sobrescritos) — o mesmo do app e da Sofia
    if (data.status === "canceled") {
      /*
       * "Cancelar e devolver": o banco confere quem devolve (a dona ou a sócia) e o valor lido na tela, e grava
       * o cancelamento com a reserva da devolução, na mesma transação. Aqui só se pede à Stripe o que já ficou
       * decidido; se o servidor cair no meio, a varredura conclui.
       */
      if (data.devolver) {
        const { data: raw, error: erroDevolver } = await context.supabase.rpc(
          "brizu_cancelar_e_devolver",
          {
            _appointment_id: data.appointmentId,
            _payment_id: data.devolver.pagamentoId,
            _saldo_cents: data.devolver.saldoCentavos,
          },
        );
        if (erroDevolver) throw erroDevolver;
        const feito = raw as
          | { ok: true; code?: "JA_CANCELADO" }
          | {
              ok: false;
              code:
                | "NAO_ENCONTRADO"
                | "ESTADO_INVALIDO"
                | "VALOR_MUDOU"
                | "DEVOLUCAO_JA_PEDIDA"
                | "REPASSE_A_REFAZER";
            };
        if (!feito.ok) {
          if (feito.code === "VALOR_MUDOU")
            return { ok: false as const, code: "PAYMENT_CHANGED" as const };
          if (feito.code === "DEVOLUCAO_JA_PEDIDA")
            return { ok: false as const, code: "REFUND_ALREADY_REQUESTED" as const };
          if (feito.code === "REPASSE_A_REFAZER")
            return { ok: false as const, code: "REFUND_TRANSFER_PENDING" as const };
          return {
            ok: false as const,
            code:
              feito.code === "ESTADO_INVALIDO"
                ? ("INVALID_STATE" as const)
                : ("NOT_FOUND" as const),
          };
        }
        const jaCancelado = feito.code === "JA_CANCELADO";
        let devolucao: SituacaoDaDevolucao | undefined;
        if (!jaCancelado) {
          const { devolverDoCancelado } =
            await import("@/lib/financeiro/cancelar-e-devolver.server");
          devolucao = await devolverDoCancelado(
            {
              shopId: appointment.shop_id,
              appointmentId: data.appointmentId,
              userId: context.userId,
            },
            data.devolver,
          );
        }
        return {
          ok: true as const,
          code: "STATUS_UPDATED" as const,
          status: data.status,
          idempotentHit: jaCancelado,
          consumptionsCreated: 0,
          stockMovementsCreated: 0,
          ...(devolucao ? { devolucao } : {}),
          comandaAberta: await temComandaAberta(context.supabase, data.appointmentId),
        };
      }
      const { data: rpc, error } = await context.supabase.rpc("cancel_appointment", {
        _appointment_id: data.appointmentId,
        _reason: "cancelado pela equipe",
      });
      if (error) throw error;
      const row = (Array.isArray(rpc) ? rpc[0] : rpc) as {
        ok: boolean;
        error: string | null;
      } | null;
      if (!row) throw new Error("cancel_appointment_empty_result");
      if (!row.ok) {
        if (row.error === "already_closed")
          return { ok: false as const, code: "INVALID_STATE" as const };
        if (row.error === "forbidden") return { ok: false as const, code: "NOT_FOUND" as const };
        if (row.error === "signal_owner_only")
          return { ok: false as const, code: "SIGNAL_OWNER" as const };
        if (row.error === "appointment_not_found")
          return { ok: false as const, code: "NOT_FOUND" as const };
        throw new Error(row.error ?? "cancel_failed");
      }
      return {
        ok: true as const,
        code: "STATUS_UPDATED" as const,
        status: data.status,
        idempotentHit: row.error === "already_canceled",
        consumptionsCreated: 0,
        stockMovementsCreated: 0,
        comandaAberta: await temComandaAberta(context.supabase, data.appointmentId),
      };
    }

    if (data.status !== "completed") {
      /*
       * Confirmar, voltar a pendente e marcar falta: pela função do banco
       * brizu_mudar_status_atendimento (migração 20261124001920). `authenticated` só
       * tem SELECT em appointments: o UPDATE pela sessão falhava para todo mundo
       * ("permission denied"). A função confere a equipe da loja (profissional só
       * confirma e marca falta no PRÓPRIO atendimento: 20261124002980), valida a transição com a linha travada (confirmar só de
       * pendente; pendente só de confirmado; falta de qualquer status em aberto;
       * concluído, cancelado e falta não são reabertos) e grava o histórico.
       * A loja do atendimento já foi conferida acima (select com shop_id).
       */
      const { data: raw, error } = await context.supabase.rpc("brizu_mudar_status_atendimento", {
        _appointment_id: data.appointmentId,
        _status: data.status,
      });
      if (error) throw error;
      const r = raw as
        | {
            ok: true;
            status: string;
            idempotente: boolean;
            // só na falta: o evento de cobrança gravado na MESMA transação
            event_id?: string;
            charge_amount?: number | string;
          }
        | {
            ok: false;
            code:
              | "NAO_ENCONTRADO"
              | "ESTADO_INVALIDO"
              | "STATUS_INVALIDO"
              | "SEM_SESSAO"
              | "LOJA_SOMENTE_LEITURA"
              | "JA_CHEGOU"
              | "AINDA_NAO_COMECOU"
              | "FALTA_DESFEITA"
              | "PROFISSIONAL_AUSENTE";
          };
      if (!r.ok) {
        if (r.code === "NAO_ENCONTRADO") return { ok: false as const, code: "NOT_FOUND" as const };
        // ESTADO_INVALIDO: transição proibida; STATUS_INVALIDO: destino que não é
        // deste caminho (cancelar e concluir têm os seus, acima)
        if (r.code === "ESTADO_INVALIDO" || r.code === "STATUS_INVALIDO")
          return { ok: false as const, code: "INVALID_STATE" as const };
        // loja em modo leitura (plano vencido): mesma regra da política dz23_write_gate
        if (r.code === "LOJA_SOMENTE_LEITURA")
          return { ok: false as const, code: "READ_ONLY" as const };
        // cliente já chegou (check-in): não vira falta nem volta a pendente
        if (r.code === "JA_CHEGOU") return { ok: false as const, code: "ARRIVED" as const };
        if (r.code === "PROFISSIONAL_AUSENTE")
          return { ok: false as const, code: "ABSENT" as const };
        // falta do profissional (20261124002980): só depois do horário e nunca de novo numa falta que a
        // gerência já desfez
        if (r.code === "AINDA_NAO_COMECOU")
          return { ok: false as const, code: "TOO_EARLY" as const };
        if (r.code === "FALTA_DESFEITA") return { ok: false as const, code: "REVIEWED" as const };
        // sessão expirada: mensagem própria na tela, não "não foi possível"
        // (lote 20261124001950)
        if (r.code === "SEM_SESSAO")
          return { ok: false as const, code: "SESSION_EXPIRED" as const };
        throw new Error(`mudar status recusado: ${r.code}`);
      }
      // repetição do mesmo comando (retry, duplo clique, outro operador) é idempotente.
      // Falta: o banco já gravou o evento de cobrança na mesma transação e devolve o
      // valor gravado (a tela não precisa chamar recordNoShow)
      const falta =
        data.status === "no_show" && typeof r.event_id === "string"
          ? { eventId: r.event_id, chargeAmount: Number(r.charge_amount ?? 0) }
          : undefined;
      return {
        ok: true as const,
        code: "STATUS_UPDATED" as const,
        status: data.status,
        idempotentHit: Boolean(r.idempotente),
        consumptionsCreated: 0,
        stockMovementsCreated: 0,
        ...(falta ? { falta } : {}),
        // só a falta tira a comanda; confirmar e voltar a pendente não mexem nela
        comandaAberta:
          data.status === "no_show" &&
          (await temComandaAberta(context.supabase, data.appointmentId)),
      };
    }

    /*
     * Concluir dá baixa no estoque, gera receita e comissão e dispara avisos, e a função do
     * banco roda só com a chave de serviço, sem conferir quem pede. Antes dela: concluem a
     * equipe que opera a agenda (dona, admin, gerente e recepção) e o profissional SÓ no
     * próprio atendimento, a mesma régua de brizu_mudar_status_atendimento; o cliente do
     * agendamento, que também lê a linha acima, nunca. Com o plano
     * vencido, o que já estava marcado conclui; suspenso ou bloqueado pela plataforma, não:
     * brizu_pode_encerrar pela sessão (20261124003389).
     */
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { papelNoAtendimento } = await import("@/lib/agenda/quem-mexe-no-atendimento.server");
    const papel = await papelNoAtendimento(
      supabaseAdmin,
      appointment.shop_id,
      data.appointmentId,
      context.userId,
    );
    if (!papel) return { ok: false as const, code: "NOT_FOUND" as const };
    const { data: podeEncerrar, error: erroDoPlano } = await context.supabase.rpc(
      "brizu_pode_encerrar",
      { _shop_id: appointment.shop_id },
    );
    if (erroDoPlano) throw erroDoPlano;
    if (podeEncerrar !== true) return { ok: false as const, code: "READ_ONLY" as const };
    /*
     * Antes do dia do atendimento, quem opera a agenda pode concluir depois de um aviso. Sai daqui, e não da
     * tela, porque a dona que atende também conclui pela "Minha agenda". O profissional o banco recusa
     * (appointment_day_not_reached, 20261124003482).
     */
    const fuso = relogioDaLoja(appointment.shops);
    if (
      papel === "operador" &&
      !data.adiantar &&
      hojeNaLoja(new Date(), fuso) < diaNaLoja(appointment.starts_at, fuso)
    )
      return { ok: false as const, code: "CONFIRM_EARLY" as const };

    const { data: raw, error } = await supabaseAdmin.rpc("complete_appointment_with_consumption", {
      _appointment_id: data.appointmentId,
      _recorded_by: context.userId,
    });
    if (error) {
      const code = knownConsumptionError(error.message ?? "");
      if (code) return { ok: false as const, code };
      throw error;
    }
    const row = (Array.isArray(raw) ? raw[0] : raw) as CompletionRpcRow | null;
    if (!row) throw new Error("appointment_completion_empty_result");
    return {
      ok: true as const,
      code: row.idempotent_hit ? ("ALREADY_COMPLETED" as const) : ("COMPLETED" as const),
      status: "completed" as const,
      idempotentHit: Boolean(row.idempotent_hit),
      consumptionsCreated: Number(row.consumptions_created ?? 0),
      stockMovementsCreated: Number(row.stock_movements_created ?? 0),
    };
  });
