import { useEffect, useState } from "react";

import { formatCents } from "@/lib/comum/format";
import { lerGorjetasDoCaixa } from "@/lib/financeiro/gorjetas";

/**
 * A linha da gorjeta em dinheiro no fechamento do caixa. Monte só DEPOIS da contagem: antes, ela entregaria parte do
 * valor esperado.
 */
export function GorjetasNoCaixa({ sessao }: { sessao: string }) {
  const [lida, setLida] = useState<{ entrou_cents: number; saiu_cents: number } | "falhou" | null>(
    null,
  );
  useEffect(() => {
    let vale = true;
    lerGorjetasDoCaixa(sessao).then(
      (r) => vale && setLida(r),
      () => vale && setLida("falhou"),
    );
    return () => {
      vale = false;
    };
  }, [sessao]);
  if (lida === "falhou") {
    return (
      <p>
        Se houve gorjeta em dinheiro, ela já está no esperado. Não foi possível mostrar o valor.
      </p>
    );
  }
  if (!lida || (lida.entrou_cents === 0 && lida.saiu_cents === 0)) return null;
  return (
    <p>
      Gorjetas em dinheiro, já no esperado: entraram {formatCents(lida.entrou_cents)} e saíram{" "}
      {formatCents(lida.saiu_cents)}.
    </p>
  );
}
