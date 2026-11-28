import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { formatMoney } from "@/lib/format";
import { escolherPagamento, type LinhaDePagamento } from "@/lib/pagamento-agendamento";

/*
 * B11.4 — status do pagamento online no agendamento (painel da loja).
 * Lê customer_payments do agendamento; a RLS só deixa o dono principal ver, então
 * para a equipe o selo simplesmente não aparece. Pix gerado e não compensado
 * aparece como "aguardando", nunca como pago.
 */
type Linha = LinhaDePagamento;

const ROTULO: Record<string, { texto: string; tom: "ok" | "espera" | "alerta" | "neutro" }> = {
  PAID: { texto: "Pago online", tom: "ok" },
  PARTIALLY_REFUNDED: { texto: "Pago, estornado em parte", tom: "alerta" },
  REFUNDED: { texto: "Estornado", tom: "alerta" },
  CHARGEBACK: { texto: "Pagamento contestado", tom: "alerta" },
  PROCESSING: { texto: "Pix aguardando confirmação", tom: "espera" },
  PENDING: { texto: "Aguardando pagamento online", tom: "espera" },
  FAILED: { texto: "Pagamento não concluído", tom: "neutro" },
  EXPIRED: { texto: "Pagamento não concluído", tom: "neutro" },
  CANCELLED: { texto: "Pagamento não concluído", tom: "neutro" },
};

const CLASSE: Record<"ok" | "espera" | "alerta" | "neutro", string> = {
  ok: "bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/20",
  espera: "text-foreground",
  alerta: "border-destructive/40 text-destructive",
  neutro: "text-muted-foreground",
};

export function PagamentoDoAgendamento({ appointmentId }: { appointmentId: string }) {
  const [linha, setLinha] = useState<Linha | null>(null);
  useEffect(() => {
    let vivo = true;
    void supabase
      .from("customer_payments")
      .select("status, amount_cents, method, created_at")
      .eq("appointment_id", appointmentId)
      // o mesmo conjunto que o cliente vê (só a cobrança online da Stripe)
      .eq("provider", "STRIPE")
      .then(({ data, error }) => {
        if (!vivo || error) return;
        setLinha(escolherPagamento((data ?? []) as Linha[]));
      });
    return () => {
      vivo = false;
    };
  }, [appointmentId]);

  if (!linha) return null;
  const rotulo = ROTULO[linha.status] ?? { texto: "Pagamento online", tom: "neutro" as const };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Badge variant="outline" className={CLASSE[rotulo.tom]}>
        {rotulo.texto}
      </Badge>
      <span className="text-muted-foreground">
        {formatMoney(linha.amount_cents / 100)}
        {linha.method === "PIX" ? " · Pix" : linha.method === "CARD" ? " · cartão" : ""}
      </span>
    </div>
  );
}
