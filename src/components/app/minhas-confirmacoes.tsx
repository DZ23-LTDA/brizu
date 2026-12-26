import { useEffect, useState } from "react";

import { Card } from "@/components/ui/card";
import { minhasConfirmacoes, type Confirmacao } from "@/lib/clientes/titular-da-ficha";
import { logger } from "@/lib/infra/logger";

/** Onde e quando um estabelecimento confirmou que a pessoa é a dona da ficha. */
export function MinhasConfirmacoes() {
  const [lista, setLista] = useState<Confirmacao[]>([]);
  useEffect(() => {
    let vivo = true;
    minhasConfirmacoes()
      .then((l) => vivo && setLista(l))
      .catch(() => logger.warn("[confirmacoes] não deu para ler"));
    return () => {
      vivo = false;
    };
  }, []);
  if (lista.length === 0) return null;
  return (
    <Card className="space-y-2 p-5">
      <h2 className="font-semibold">Identidade confirmada</h2>
      <ul className="space-y-1 text-sm text-muted-foreground">
        {lista.map((c) => (
          <li key={c.loja + c.confirmadaEm}>
            {c.loja} confirmou que é você em {new Date(c.confirmadaEm).toLocaleDateString("pt-BR")}.
          </li>
        ))}
      </ul>
    </Card>
  );
}
