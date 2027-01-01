import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { escolherPagamento, saldoEstornavel } from "@/lib/financeiro/pagamento-agendamento";

/** Reserva feita e pedido na Stripe sem confirmação: os mesmos estados do banco. */
const ESTORNO_EM_ABERTO = ["RESERVED", "PENDING"];

/**
 * O pagamento online de um atendimento com saldo ainda não devolvido, ou null. A MESMA
 * escolha do painel (escolherPagamento e saldoEstornavel), menos os estornos já pedidos e
 * ainda abertos: é a conta de brizu_reservar_estorno (20261124001550), que recusaria um
 * valor maior DEPOIS de o atendimento já estar cancelado. Lê com a chave de serviço: quem chama confere antes se a
 * pessoa pode ver ESTE atendimento.
 */
export async function pagoComSaldo(
  admin: SupabaseClient<Database>,
  shopId: string,
  appointmentId: string,
): Promise<{ id: string; saldoCentavos: number } | null> {
  const { data, error } = await admin
    .from("customer_payments")
    .select("id, status, amount_cents, refunded_cents, method, created_at")
    .eq("shop_id", shopId)
    .eq("appointment_id", appointmentId)
    .eq("provider", "STRIPE");
  if (error) throw new Error(`pago_no_cancelamento: ${error.message}`);
  const linha = escolherPagamento(data ?? []);
  if (!linha) return null;
  const { data: abertos, error: erroAbertos } = await admin
    .from("customer_payment_refunds")
    .select("amount_cents")
    .eq("payment_id", linha.id)
    .in("status", ESTORNO_EM_ABERTO);
  if (erroAbertos) throw new Error(`pago_no_cancelamento: ${erroAbertos.message}`);
  const emAberto = (abertos ?? []).reduce((soma, r) => soma + r.amount_cents, 0);
  const saldoCentavos = saldoEstornavel(linha) - emAberto;
  return saldoCentavos > 0 ? { id: linha.id, saldoCentavos } : null;
}
