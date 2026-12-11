import { supabase } from "@/integrations/supabase/client";
import { normalizePhone } from "@/lib/format";

export type QuickCreateClientInput = {
  shopId: string;
  name: string;
  phone: string;
};

export type QuickCreateClientResult = {
  id: string;
  name: string;
  phone: string;
  reused: boolean;
};

/**
 * Find-or-create a client by phone within a shop.
 * - Normalizes phone to digits.
 * - If a client with the same normalized phone already exists in the shop, reuses it.
 * - Otherwise inserts a new row in `clients` (RLS scoped to shop members).
 */
export async function findOrCreateClientByPhone(
  input: QuickCreateClientInput,
): Promise<QuickCreateClientResult> {
  const name = (input.name ?? "").trim();
  const phoneDigits = normalizePhone(input.phone ?? "");
  if (!input.shopId) throw new Error("shop_id obrigatório");
  if (!name) throw new Error("Informe o nome do cliente.");
  if (phoneDigits.length < 10 || phoneDigits.length > 11) {
    throw new Error("Telefone inválido. Use DDD + número.");
  }

  // Busca otimizada por telefone normalizado
  const { data: match, error: selErr } = await supabase
    .from("clients")
    .select("id, name, phone")
    .eq("shop_id", input.shopId)
    .eq("phone", phoneDigits)
    .maybeSingle();

  if (selErr) throw selErr;

  if (match) {
    return { id: match.id, name: match.name, phone: match.phone, reused: true };
  }

  const { data: created, error: insErr } = await supabase
    .from("clients")
    .insert({ shop_id: input.shopId, name, phone: phoneDigits })
    .select("id, name, phone")
    .single();
  if (insErr) throw insErr;
  const row = created as { id: string; name: string; phone: string };
  return { id: row.id, name: row.name, phone: row.phone, reused: false };
}
