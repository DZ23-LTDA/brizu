import { useState } from "react";
import { toast } from "sonner";

import { DialogoDaForma } from "@/components/gorjetas/dialogo-da-forma";
import { Button } from "@/components/ui/button";
import { formatCents } from "@/lib/comum/format";
import {
  devolverGorjeta,
  TEXTOS_DA_GORJETA,
  type GorjetaDaComanda,
} from "@/lib/financeiro/gorjetas";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** As gorjetas da comanda fechada. Quem devolve ao cliente é a dona ou a sócia. */
export function GorjetasDaComanda({
  gorjetas,
  podeDevolver,
  aoMudar,
}: {
  gorjetas: GorjetaDaComanda[];
  podeDevolver: boolean;
  aoMudar: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const [devolvendo, setDevolvendo] = useState<GorjetaDaComanda | null>(null);
  if (gorjetas.length === 0) return null;
  return (
    <section aria-label="Gorjetas" className="space-y-3 border-t pt-4">
      <h3 className="text-sm font-medium">Gorjetas</h3>
      <ul className="divide-y">
        {gorjetas.map((g) => (
          <li key={g.id} className="flex items-start justify-between gap-3 py-3 text-sm">
            <div className="min-w-0">
              <p className="[overflow-wrap:anywhere]">{g.nome}</p>
              {g.devolvida ? (
                <p className="text-xs text-muted-foreground">{doRamo("Devolvida ao cliente")}</p>
              ) : null}
            </div>
            <div className="shrink-0 text-right">
              <p className={g.devolvida ? "tabular-nums line-through" : "font-medium tabular-nums"}>
                {formatCents(g.centavos)}
              </p>
              <p className="text-xs text-muted-foreground">{rotuloMetodoPagamento(g.forma)}</p>
              {podeDevolver && !g.devolvida ? (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={doRamo`Devolver ao cliente a gorjeta de ${g.nome}`}
                  onClick={() => setDevolvendo(g)}
                >
                  Devolver
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {devolvendo ? (
        <DialogoDaForma
          titulo={doRamo("Devolver a gorjeta ao cliente?")}
          descricao={
            devolvendo.entregue
              ? TEXTOS_DA_GORJETA.saiDoEstabelecimento
              : `Os ${formatCents(devolvendo.centavos)} deixam de ser devidos a ${devolvendo.nome}.`
          }
          rotuloConfirmar="Registrar devolução"
          onFechar={() => setDevolvendo(null)}
          onConfirmar={async (forma) => {
            const r = await devolverGorjeta(devolvendo.id, forma);
            aoMudar();
            if (!r.ok) return r.mensagem;
            toast.success("Devolução da gorjeta registrada.");
            return null;
          }}
        />
      ) : null}
    </section>
  );
}
