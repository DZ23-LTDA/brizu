import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  pareceTelefone,
  temLetraOuNumero,
  termoDeBuscaSeguro,
  termoDeEmailSeguro,
  valorEntreAspas,
} from "@/lib/busca-segura";

// ============================================================
// Customer Core (§21) — ÚNICO: tabela `clients`.
// Dedup garantido por unique (shop_id, phone) + normalização server-side.
// Histórico (appointments/financeiro) é agregado, nunca duplicado.
// ============================================================

const uuid = z.string().uuid();

/** Normaliza telefone no servidor: só dígitos e '+' inicial (mesma regra do guest booking). */
export function normalizePhoneServer(raw: string): string {
  const stripped = raw.replace(/[^\d+]/g, "").replace(/\+/g, "");
  return stripped ? `+${stripped}` : "";
}

const customerFields = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(8).max(32),
  email: z.string().email().max(200).optional().or(z.literal("")),
  birthday: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  notes: z.string().trim().max(2000).optional(),
});

/** Cria ou atualiza pelo telefone (dedup §21). Autoridade servidor. */
export const upsertCustomerCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string } & z.infer<typeof customerFields>) =>
    customerFields.extend({ shopId: uuid }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const phone = normalizePhoneServer(data.phone);
    if (phone.length < 9) throw new Error("phone_invalid");
    const { data: row, error } = await context.supabase
      .from("clients")
      .upsert(
        {
          shop_id: data.shopId,
          name: data.name,
          phone,
          email: data.email || null,
          birthday: data.birthday ?? null,
          notes: data.notes ?? null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "shop_id,phone" },
      )
      .select(
        "id, name, phone, email, birthday, notes, loyalty_points, reliability_score, total_completed, total_no_shows, total_canceled, created_at",
      )
      .single();
    if (error) throw error;
    return row;
  });

export const getCustomerCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { id: string }) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("clients")
      .select(
        "id, shop_id, name, phone, email, birthday, notes, loyalty_points, cashback_balance, reliability_score, total_completed, total_no_shows, total_canceled, preferred_professional_id, created_at",
      )
      .eq("id", data.id)
      .single();
    if (error) throw error;
    return row;
  });

/** Busca por nome/telefone/email dentro do tenant (RLS já limita). */
export const searchCustomersCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; query: string; limit?: number }) =>
    z
      .object({
        shopId: uuid,
        query: z.string().trim().min(1).max(100),
        limit: z.number().int().min(1).max(100).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Busca por nome e e-mail e, se o termo parece telefone, também pelo telefone
    // normalizado. O texto digitado não entra cru no .or() do PostgREST (F24):
    // cada valor passa pelo termo permitido e vai entre aspas.
    const nome = termoDeBuscaSeguro(data.query);
    const email = termoDeEmailSeguro(data.query);
    // "+dígitos" (só dígitos e "+"): a mesma comparação exata de antes
    const phone = normalizePhoneServer(data.query);
    const partes: string[] = [];
    if (nome && temLetraOuNumero(nome)) partes.push(`name.ilike.${valorEntreAspas(`%${nome}%`)}`);
    // "_" sozinho seria curinga do LIKE e casaria qualquer e-mail: o termo
    // precisa de letra ou número
    if (email && temLetraOuNumero(email))
      partes.push(`email.ilike.${valorEntreAspas(`%${email}%`)}`);
    // telefone só quando o texto parece telefone ("Cliente 123456789" não é)
    if (pareceTelefone(data.query) && phone.length >= 9)
      partes.push(`phone.eq.${valorEntreAspas(phone)}`);
    if (partes.length === 0) return [];
    const q = context.supabase
      .from("clients")
      .select("id, name, phone, email, loyalty_points, reliability_score, created_at")
      .eq("shop_id", data.shopId)
      .limit(data.limit ?? 20)
      .or(partes.join(","));
    const { data: rows, error } = await q.order("name", { ascending: true });
    if (error) throw error;
    return rows ?? [];
  });

/** Histórico unificado: appointments + relação financeira agregada (§21). */
export const getCustomerHistoryCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { customerId: string; limit?: number }) =>
    z.object({ customerId: uuid, limit: z.number().int().min(1).max(200).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: customer, error: cErr } = await context.supabase
      .from("clients")
      .select(
        "id, loyalty_points, cashback_balance, total_completed, total_no_shows, total_canceled",
      )
      .eq("id", data.customerId)
      .single();
    if (cErr) throw cErr;
    const { data: appointments, error: aErr } = await context.supabase
      .from("appointments")
      .select(
        "id, starts_at, ends_at, status, price, service:services(name, duration_minutes), professional:professionals(name)",
      )
      .eq("client_id", data.customerId)
      .order("starts_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (aErr) throw aErr;
    return {
      customer,
      appointments: appointments ?? [],
      totals: {
        completed: customer.total_completed,
        noShows: customer.total_no_shows,
        canceled: customer.total_canceled,
        loyaltyPoints: customer.loyalty_points,
        cashbackBalance: customer.cashback_balance,
      },
    };
  });

/** Atualização parcial (notas, aniversário, preferências). */
export const updateCustomerCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      id: string;
      name?: string;
      email?: string;
      birthday?: string;
      notes?: string;
      preferredProfessionalId?: string | null;
    }) =>
      z
        .object({
          id: uuid,
          name: z.string().trim().min(2).max(120).optional(),
          email: z.string().email().max(200).optional(),
          birthday: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          notes: z.string().trim().max(2000).optional(),
          preferredProfessionalId: uuid.nullable().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const patch: {
      updated_at: string;
      name?: string;
      email?: string | null;
      birthday?: string | null;
      notes?: string | null;
      preferred_professional_id?: string | null;
    } = { updated_at: new Date().toISOString() };
    if (data.name !== undefined) patch.name = data.name;
    if (data.email !== undefined) patch.email = data.email || null;
    if (data.birthday !== undefined) patch.birthday = data.birthday;
    if (data.notes !== undefined) patch.notes = data.notes;
    if (data.preferredProfessionalId !== undefined)
      patch.preferred_professional_id = data.preferredProfessionalId;
    const { data: row, error } = await context.supabase
      .from("clients")
      .update(patch)
      .eq("id", data.id)
      .select("id, name, phone, email, birthday, notes, preferred_professional_id")
      .single();
    if (error) throw error;
    return row;
  });
