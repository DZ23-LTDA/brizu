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

/** Sincroniza a lista de serviços do profissional (autoridade servidor). */
export const syncProfessionalServices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { professionalId: string; shopId: string; serviceIds: string[] }) =>
    z.object({ professionalId: uuid, shopId: uuid, serviceIds: z.array(uuid).max(200) }).parse(d),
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
    const toRemove = [...currentIds].filter((id) => !wanted.has(id));
    const toAdd = [...wanted].filter((id) => !currentIds.has(id));
    if (toRemove.length > 0) {
      const { error } = await context.supabase
        .from("professional_services")
        .delete()
        .eq("professional_id", data.professionalId)
        .in("service_id", toRemove);
      if (error) throw error;
    }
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
    return { ok: true as const, added: toAdd.length, removed: toRemove.length };
  });

// ---------------- Regular schedule ----------------

// ---------------- Schedule exceptions ----------------
