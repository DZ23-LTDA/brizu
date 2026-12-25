import type { SupabaseClient } from "@supabase/supabase-js";

import { checkRateLimit } from "@/lib/infra/rate-limit.server";
import type { FontesDaPresenca } from "@/lib/cliente/confirmar-presenca.logica";

/**
 * Fontes ligadas ao banco. A confirmação roda com a sessão DO USUÁRIO (sem service
 * role, sem link, sem token): a função do banco prova a posse e trava a linha.
 */
export function fontesReaisDaPresenca(doUsuario: SupabaseClient, userId: string): FontesDaPresenca {
  return {
    limitar: async () => (await checkRateLimit(`presenca-no-app:${userId}`, 60, 3600)).allowed,
    confirmar: async (id) => {
      const { data, error } = await doUsuario.rpc("brizu_confirmar_presenca_do_cliente", {
        _appointment_id: id,
      });
      if (error) throw new Error("presenca_confirmar_falhou");
      return String(data);
    },
  };
}
