import { supabase } from "@/integrations/supabase/client";
import { MENSAGEM_TELEFONE_INVALIDO, telefoneNacional } from "@/lib/comum/phone";

type QuickCreateClientInput = {
  shopId: string;
  name: string;
  phone: string;
};

/**
 * O telefone já é de uma ficha da loja (sem marca de conciliação: o índice
 * único ignora as marcadas) que esta pessoa não consegue ver pela RLS: em vez
 * do erro cru do Postgres (23505), uma mensagem que diz o que fazer.
 */
export const MENSAGEM_TELEFONE_DE_OUTRA_FICHA =
  "Este telefone já está em outra ficha desta empresa. Procure o cliente pelo nome ou peça à gestão para conferir as fichas.";

/** O índice único do telefone da ficha (20261124002390). */
const UNICO_DO_TELEFONE = "clients_shop_fone_nacional_uniq";

type QuickCreateClientResult = {
  id: string;
  name: string;
  phone: string;
  reused: boolean;
};

/**
 * Ficha da loja com este telefone (forma canônica), fora as marcadas para conciliação.
 * 3661: o telefone não é mais filtrável na leitura direta (coluna revogada); a busca por
 * telefone é no servidor (brizu_ficha_por_telefone), que devolve só id e nome. O telefone
 * da ficha encontrada é o próprio `telefone` procurado.
 */
async function fichaPeloTelefone(shopId: string, telefone: string) {
  const { data, error } = (await supabase.rpc("brizu_ficha_por_telefone", {
    _shop_id: shopId,
    _phone: telefone,
  })) as unknown as {
    data: Array<{ id: string; name: string }> | null;
    error: { message: string } | null;
  };
  if (error) throw new Error(error.message);
  const row = (data ?? [])[0];
  return row ? { id: row.id, name: row.name, phone: telefone } : null;
}

/**
 * Find-or-create a client by phone within a shop.
 * - Telefone na forma canônica da ficha (F23, migração 20261124002390): DDD +
 *   número, só do Brasil; o banco grava e confere a mesma forma.
 * - If a client with the same phone already exists in the shop, reuses it.
 * - Otherwise inserts a new row in `clients` (RLS scoped to shop members). Two
 *   creations at the same time: the second one hits the unique and reuses the
 *   first.
 */
export async function findOrCreateClientByPhone(
  input: QuickCreateClientInput,
): Promise<QuickCreateClientResult> {
  const name = (input.name ?? "").trim();
  const telefone = telefoneNacional(input.phone);
  if (!input.shopId) throw new Error("shop_id obrigatório");
  if (!name) throw new Error("Informe o nome do cliente.");
  if (!telefone) throw new Error(MENSAGEM_TELEFONE_INVALIDO);

  const match = await fichaPeloTelefone(input.shopId, telefone);
  if (match) {
    return { id: match.id, name: match.name, phone: match.phone, reused: true };
  }

  const { data: created, error: insErr } = await supabase
    .from("clients")
    .insert({ shop_id: input.shopId, name, phone: telefone })
    // 3661: RETURNING não pode trazer phone (coluna revogada); o telefone é o `telefone` inserido
    .select("id, name")
    .single();
  if (insErr) {
    // outra tela criou a mesma ficha agora: reaproveita
    if (insErr.code === "23505") {
      const outra = await fichaPeloTelefone(input.shopId, telefone);
      if (outra) return { id: outra.id, name: outra.name, phone: outra.phone, reused: true };
      // só o único do telefone vira a mensagem; outra violação sobe como veio
      if (`${insErr.message ?? ""} ${insErr.details ?? ""}`.includes(UNICO_DO_TELEFONE))
        throw Object.assign(new Error(MENSAGEM_TELEFONE_DE_OUTRA_FICHA), { code: "23505" });
    }
    throw insErr;
  }
  const row = created as { id: string; name: string };
  return { id: row.id, name: row.name, phone: telefone, reused: false };
}
