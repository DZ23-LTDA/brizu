// Server function para criação manual de agendamentos pela agenda admin.
// Usa book_appointment_admin (que é restrito a service_role) via supabaseAdmin,
// após validar que o usuário autenticado é membro da loja (is_shop_member).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const Input = z.object({
  shop_id: z.string().uuid(),
  professional_id: z.string().uuid(),
  service_id: z.string().uuid(),
  client_id: z.string().uuid(),
  starts_at: z.string(),
  ends_at: z.string(),
  price: z.number().nonnegative(),
  notes: z.string().optional().nullable(),
});

export const bookAppointmentAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => Input.parse(d))
  .handler(async ({ data, context }) => {
    // Garante que o usuário tem vínculo com a loja antes de usar service_role.
    const { data: isMember, error: memberErr } = await context.supabase.rpc("is_shop_member", {
      _shop_id: data.shop_id,
      _user_id: context.userId,
    });
    if (memberErr) throw new Error(memberErr.message);
    if (!isMember) throw new Error("not_authorized");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rpcData, error } = await supabaseAdmin.rpc("book_appointment_admin", {
      _shop_id: data.shop_id,
      _professional_id: data.professional_id,
      _service_id: data.service_id,
      _client_id: data.client_id,
      _starts_at: data.starts_at,
      _ends_at: data.ends_at,
      _price: data.price,
      _notes: data.notes ?? undefined,
    });
    const row = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | { ok: boolean; appointment_id: string | null; error: string | null }
      | null
      | undefined;
    if (error) return { ok: false as const, appointment_id: null, error: error.message };
    if (!row) return { ok: false as const, appointment_id: null, error: "empty_response" };
    return {
      ok: row.ok,
      appointment_id: row.appointment_id,
      error: row.error,
    };
  });
