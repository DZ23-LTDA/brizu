import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// ============================================================
// Consumption (§29): ServiceConsumptionTemplate + ActualConsumption.
// Unidades decimais ml/g/kg/l. Expected ≠ Actual sempre preservado.
// Atendimento concluído dispara consumo real via RPC transacional
// (apply_consumption_for_appointment) — balance nunca do frontend.
// ============================================================

const uuid = z.string().uuid();
const UNITS = ["un", "ml", "l", "g", "kg", "cx", "pct", "fr"] as const;

type CompletionRpcRow = {
  appointment_id: string;
  consumptions_created: number;
  stock_movements_created: number;
  idempotent_hit: boolean;
};

const APPOINTMENT_STATUSES = ["pending", "confirmed", "completed", "canceled", "no_show"] as const;

function knownConsumptionError(message: string) {
  if (message.includes("insufficient_stock")) return "INSUFFICIENT_STOCK" as const;
  if (message.includes("legacy_completed_without_consumption")) return "LEGACY_COMPLETED" as const;
  if (message.includes("invalid_appointment_state")) return "INVALID_STATE" as const;
  if (message.includes("appointment_not_found")) return "NOT_FOUND" as const;
  if (message.includes("invalid_template_items")) return "INVALID_TEMPLATE_ITEMS" as const;
  if (message.includes("service_not_found")) return "SERVICE_NOT_FOUND" as const;
  return null;
}

/** Lista templates de consumo esperado por serviço (fonte do Expected). */
export const listConsumptionTemplates = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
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

/** Cria/atualiza template de consumo esperado (Expected é server-authority). */
export const upsertConsumptionTemplate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      serviceId: string;
      productId: string;
      expectedQuantity: number;
      unit?: (typeof UNITS)[number];
      active?: boolean;
    }) =>
      z
        .object({
          shopId: uuid,
          serviceId: uuid,
          productId: uuid,
          expectedQuantity: z.number().gt(0).max(1_000_000),
          unit: z.enum(UNITS).optional(),
          active: z.boolean().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory",
      { _shop_id: data.shopId },
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    // Membership gate via RLS: service precisa pertencer ao tenant do membro.
    const { data: svc, error: sErr } = await context.supabase
      .from("services")
      .select("id")
      .eq("id", data.serviceId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (sErr) throw sErr;
    if (!svc) return { ok: false as const, code: "SERVICE_NOT_FOUND" };
    const { data: prod, error: pErr } = await context.supabase
      .from("products")
      .select("id")
      .eq("id", data.productId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (pErr) throw pErr;
    if (!prod) return { ok: false as const, code: "PRODUCT_NOT_FOUND" };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: raw, error } = await supabaseAdmin.rpc("upsert_service_consumption_template", {
      _shop_id: data.shopId,
      _service_id: data.serviceId,
      _product_id: data.productId,
      _expected_quantity: data.expectedQuantity,
      _active: data.active ?? true,
    });
    if (error) {
      const code = knownConsumptionError(error.message ?? "");
      if (code) return { ok: false as const, code };
      throw error;
    }
    const row = (Array.isArray(raw) ? raw[0] : raw) as {
      template_id: string;
      expected_quantity: number;
    } | null;
    if (!row) throw new Error("template_upsert_empty_result");
    return {
      ok: true as const,
      code: "TEMPLATE_SAVED",
      templateId: row.template_id,
      expectedQuantity: row.expected_quantity,
    };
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

/** Único contrato de mudança de status usado pela Agenda e Operação de Hoje. */
export const setAppointmentStatusServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; appointmentId: string; status: string }) =>
    z
      .object({
        shopId: uuid,
        appointmentId: uuid,
        status: z.enum(APPOINTMENT_STATUSES),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: appointment, error: appointmentError } = await context.supabase
      .from("appointments")
      .select("id, shop_id")
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (appointmentError) throw appointmentError;
    if (!appointment) return { ok: false as const, code: "NOT_FOUND" as const };

    // cancelar passa pelo RPC atômico (trava a linha; só pending/confirmed
    // cancelam; concluído ou falta não são sobrescritos) — o mesmo do app e da Sofia
    if (data.status === "canceled") {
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
      };
    }

    if (data.status !== "completed") {
      /*
       * Confirmar, voltar a pendente e marcar falta: pela função do banco
       * brizu_mudar_status_atendimento (migração 20261124001920). `authenticated` só
       * tem SELECT em appointments: o UPDATE pela sessão falhava para todo mundo
       * ("permission denied"). A função confere a equipe da loja (profissional só
       * confirma o próprio), valida a transição com a linha travada (confirmar só de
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
              | "JA_CHEGOU";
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
      };
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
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

/** Atendimento concluído → consumo real transacional (§29).
 *  All-or-nothing: estoque insuficiente aborta tudo (RPC raise insufficient_stock).
 *  Idempotente: reaplicar no mesmo atendimento não duplica baixa. */
export const applyAppointmentConsumption = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; appointmentId: string }) =>
    z.object({ shopId: uuid, appointmentId: uuid }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory",
      { _shop_id: data.shopId },
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    // Gate de tenant/membership ANTES do RPC admin (RLS do usuário).
    const { data: appt, error: aErr } = await context.supabase
      .from("appointments")
      .select("id")
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (aErr) throw aErr;
    if (!appt) return { ok: false as const, code: "NOT_FOUND" };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await supabaseAdmin.rpc("complete_appointment_with_consumption", {
      _appointment_id: data.appointmentId,
      _recorded_by: context.userId,
    });
    if (error) {
      const code = knownConsumptionError(error.message ?? "");
      if (code) return { ok: false as const, code };
      throw error;
    }
    const row = (Array.isArray(rows) ? rows[0] : rows) as CompletionRpcRow | null;
    if (!row) throw new Error("appointment_completion_empty_result");
    return {
      ok: true as const,
      code: row.idempotent_hit ? ("ALREADY_COMPLETED" as const) : ("CONSUMPTION_APPLIED" as const),
      consumptionsCreated: Number(row?.consumptions_created ?? 0),
      stockMovementsCreated: Number(row?.stock_movements_created ?? 0),
    };
  });

/** Trilha de consumo real — Expected vs Actual por atendimento (§29). */
export const listActualConsumptions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; appointmentId?: string; limit?: number }) =>
    z
      .object({
        shopId: uuid,
        appointmentId: uuid.optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory",
      { _shop_id: data.shopId },
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    let q = context.supabase
      .from("actual_consumptions")
      .select(
        "id, appointment_id, product_id, template_id, expected_quantity, actual_quantity, unit, recorded_by, created_at",
      )
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (data.appointmentId) q = q.eq("appointment_id", data.appointmentId);
    const { data: rows, error } = await q;
    if (error) throw error;
    return { consumptions: rows ?? [] };
  });
