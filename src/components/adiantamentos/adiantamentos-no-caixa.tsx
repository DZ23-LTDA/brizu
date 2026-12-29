import { useEffect, useState } from "react";

import { formatCents } from "@/lib/comum/format";
import { lerAdiantamentosDoCaixa } from "@/lib/financeiro/adiantamentos";

/**
 * A linha do adiantamento em dinheiro no fechamento do caixa. Monte só DEPOIS da contagem: antes, ela entregaria parte do valor
 * esperado, e o banco recusa.
 */
export function AdiantamentosNoCaixa({ sessao }: { sessao: string }) {
  const [lido, setLido] = useState<{ saiu_cents: number; voltou_cents: number } | "falhou" | null>(
    null,
  );
  useEffect(() => {
    let vale = true;
    lerAdiantamentosDoCaixa(sessao).then(
      (r) => vale && setLido(r),
      () => vale && setLido("falhou"),
    );
    return () => {
      vale = false;
    };
  }, [sessao]);
  if (lido === "falhou") {
    return (
      <p>
        Se houve adiantamento em dinheiro, ele já está no esperado. Não foi possível mostrar o
        valor.
      </p>
    );
  }
  if (!lido || (lido.saiu_cents === 0 && lido.voltou_cents === 0)) return null;
  return (
    <p>
      Adiantamentos a profissionais em dinheiro, já no esperado: saíram{" "}
      {formatCents(lido.saiu_cents)} e voltaram {formatCents(lido.voltou_cents)}.
    </p>
  );
}
