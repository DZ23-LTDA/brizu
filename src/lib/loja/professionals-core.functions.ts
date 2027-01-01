import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// ============================================================
// Professionals Core (§8) — server authority.
// Professional ≠ User: user_id é opcional e NUNCA cria conta.
// Hard-delete NÃO é exposto: desativação preserva histórico (§8).
// RBAC: RLS das tabelas (members read / owner write) + validação server-side.
// ============================================================

const uuid = z.string().uuid();

// ---------------- Service assignment ----------------

/**
 * Sincroniza a lista de serviços do profissional (autoridade servidor). Com `onlyAdd`, só INCLUI os serviços
 * dados e nunca remove: quem liga um serviço a um profissional não apaga vínculo que outra sessão criou depois.
 * Com `removeServiceIds`, grava só a DIFERENÇA (inclui `serviceIds` e remove só os listados), também sem
 * trocar o conjunto: o que outra sessão vinculou no meio do caminho fica.
 */
export const syncProfessionalServices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      professionalId: string;
      shopId: string;
      serviceIds: string[];
      onlyAdd?: boolean;
      removeServiceIds?: string[];
    }) =>
      z
        .object({
          professionalId: uuid,
          shopId: uuid,
          serviceIds: z.array(uuid).max(200),
          onlyAdd: z.boolean().optional(),
          removeServiceIds: z.array(uuid).max(200).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Serviços precisam existir e pertencer à MESMA loja (defesa em profundidade;
    // o trigger check_professional_service_same_shop é o backstop no banco).
    if (data.serviceIds.length > 0) {
      const { data: services, error: svcErr } = await context.supabase
        .from("services")
        .select("id")
        .eq("shop_id", data.shopId)
        .in("id", data.serviceIds);
      if (svcErr) throw svcErr;
      if ((services ?? []).length !== new Set(data.serviceIds).size) {
        throw new Error("service_not_in_shop");
      }
    }
    const { data: current, error: curErr } = await context.supabase
      .from("professional_services")
      .select("service_id")
      .eq("professional_id", data.professionalId);
    if (curErr) throw curErr;
    const currentIds = new Set((current ?? []).map((r) => r.service_id));
    const wanted = new Set(data.serviceIds);
    const toRemove = data.removeServiceIds
      ? data.removeServiceIds.filter((id) => currentIds.has(id) && !wanted.has(id))
      : data.onlyAdd
        ? []
        : [...currentIds].filter((id) => !wanted.has(id));
    const toAdd = [...wanted].filter((id) => !currentIds.has(id));
    // inclui ANTES de remover: se a inclusão falhar nada foi tirado; se a remoção falhar, sobra vínculo a mais
    // (nunca a menos, que tiraria o serviço do agendamento)
    if (toAdd.length > 0) {
      const { error } = await context.supabase.from("professional_services").insert(
        toAdd.map((serviceId) => ({
          professional_id: data.professionalId,
          service_id: serviceId,
          shop_id: data.shopId,
        })),
      );
      if (error) throw error;
    }
    if (toRemove.length > 0) {
      const { error } = await context.supabase
        .from("professional_services")
        .delete()
        .eq("professional_id", data.professionalId)
        .in("service_id", toRemove);
      if (error) throw error;
    }
    return { ok: true as const, added: toAdd.length, removed: toRemove.length };
  });

/**
 * Preço e duração próprios do profissional nos serviços que ele faz (nulo = o do serviço). A RLS de
 * professional_services decide quem grava; os limites são também do banco.
 */
export const salvarValoresProprios = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      professionalId: string;
      shopId: string;
      valores: Array<{ serviceId: string; price: number | null; duration_minutes: number | null }>;
    }) =>
      z
        .object({
          professionalId: uuid,
          shopId: uuid,
          valores: z
            .array(
              z.object({
                serviceId: uuid,
                price: z.number().min(0).nullable(),
                duration_minutes: z.number().int().min(5).max(480).nullable(),
              }),
            )
            .min(1)
            .max(200),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("professional_services").upsert(
      data.valores.map((v) => ({
        professional_id: data.professionalId,
        service_id: v.serviceId,
        shop_id: data.shopId,
        price: v.price,
        duration_minutes: v.duration_minutes,
      })),
      { onConflict: "professional_id,service_id" },
    );
    if (error) throw error;
    return { ok: true as const };
  });

// ---------------- Regular schedule ----------------

// ---------------- Schedule exceptions ----------------
