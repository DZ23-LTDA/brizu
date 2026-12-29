import { useEffect, useState } from "react";

import { formatCents } from "@/lib/comum/format";
import { lerAdiantamentosDoCaixa } from "@/lib/financeiro/adiantamentos";

/**
 * O adiantamento e a comissão pagos em dinheiro, no fechamento do caixa. Monte só DEPOIS da contagem: antes, ela entregaria parte do valor
 * esperado, e o banco recusa.
 */
export function AdiantamentosNoCaixa({ sessao }: { sessao: string }) {
  const [lido, setLido] = useState<
    Awaited<ReturnType<typeof lerAdiantamentosDoCaixa>> | "falhou" | null
  >(null);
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
        Se houve adiantamento ou comissão em dinheiro, já está no esperado. Não foi possível mostrar
        o valor.
      </p>
    );
  }
  if (!lido) return null;
  return (
    <>
      {lido.saiu_cents === 0 && lido.voltou_cents === 0 ? null : (
        <p>
          Adiantamentos a profissionais em dinheiro, já no esperado: saíram{" "}
          {formatCents(lido.saiu_cents)} e voltaram {formatCents(lido.voltou_cents)}.
        </p>
      )}
      {lido.comissoes_cents === 0 ? null : (
        <p>
          Comissões pagas em dinheiro, já no esperado: saíram {formatCents(lido.comissoes_cents)}.
        </p>
      )}
    </>
  );
}
