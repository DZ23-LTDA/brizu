import { supabase } from "@/integrations/supabase/client";

/** O que o atendimento da comanda já tem pago online (brizu_pago_online_da_comanda, 20261124003149). */
export type PagoOnline = { centavos: number; contestado: boolean };

export async function lerPagoOnline(shopId: string, comandaId: string): Promise<PagoOnline> {
  const { data, error } = await supabase.rpc("brizu_pago_online_da_comanda", {
    _shop_id: shopId,
    _comanda_id: comandaId,
  });
  if (error) throw error;
  const linha = data?.[0];
  // sem linha não é "nada pago": cobrar o total de quem já pagou é o erro que esta leitura evita
  if (!linha || !Number.isFinite(linha.pago_cents)) throw new Error("pago online sem resposta");
  return { centavos: linha.pago_cents, contestado: linha.contestado };
}

/**
 * A conta que `dz23_close_comanda` faz: o online cobre até o total, e o que passar é sobra a
 * devolver. `total` null = o navegador não sabe prever (cupom, desconto ilegível).
 */
export function contaComOnline(total: number | null, pagoOnline: number) {
  if (total === null) return null;
  const usado = Math.min(Math.max(pagoOnline, 0), total);
  return { usado, falta: total - usado, sobra: Math.max(pagoOnline, 0) - usado };
}
