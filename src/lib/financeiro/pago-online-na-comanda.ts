import { supabase } from "@/integrations/supabase/client";

/** O que o atendimento da comanda já tem pago online (brizu_pago_online_da_comanda, 20261124003149). */
export type PagoOnline = {
  centavos: number;
  contestado: boolean;
  /** contestado, e o banco já devolveu o valor ao cliente (20261124003396) */
  perdida: boolean;
};

/** Sem prazo, uma leitura que nunca volta deixaria a tela esperando para sempre, sem "Tentar de novo". */
export const PRAZO_DO_PAGO_ONLINE_MS = 8_000;

export async function lerPagoOnline(shopId: string, comandaId: string): Promise<PagoOnline> {
  if (globalThis.navigator?.onLine === false) throw new Error("pago online: sem internet");
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const { data, error } = await Promise.race([
    supabase.rpc("brizu_pago_online_da_comanda", { _shop_id: shopId, _comanda_id: comandaId }),
    new Promise<never>((_, recusar) => {
      relogio = setTimeout(
        () => recusar(new Error("pago online sem resposta no prazo")),
        PRAZO_DO_PAGO_ONLINE_MS,
      );
    }),
  ]).finally(() => clearTimeout(relogio));
  if (error) throw error;
  const linha = data?.[0];
  // sem linha não é "nada pago": cobrar o total de quem já pagou é o erro que esta leitura evita
  if (!linha || !Number.isFinite(linha.pago_cents)) throw new Error("pago online sem resposta");
  return { centavos: linha.pago_cents, contestado: linha.contestado, perdida: linha.perdida };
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
