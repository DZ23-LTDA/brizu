import { CampoDeReais } from "@/components/campo-de-reais";
import { formatCents } from "@/lib/comum/format";
import { faltaEmDinheiro, trocoDe } from "@/lib/financeiro/formas-de-pagamento";

/** Quanto o cliente entregou em dinheiro, e o troco. Só ajuda na tela: não vai ao banco. */
export function RecebidoEmDinheiro({
  id,
  emDinheiro,
  recebido,
  onRecebido,
  disabled = false,
}: {
  id: string;
  /** centavos que têm de entrar em dinheiro */
  emDinheiro: number;
  recebido: string;
  onRecebido: (texto: string) => void;
  disabled?: boolean;
}) {
  if (emDinheiro <= 0) return null;
  const troco = trocoDe(recebido, emDinheiro);
  return (
    <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-2">
      <div>
        <label htmlFor={id} className="text-xs text-muted-foreground">
          Recebido em dinheiro (R$)
        </label>
        <CampoDeReais id={id} value={recebido} onValueChange={onRecebido} disabled={disabled} />
      </div>
      {troco ? (
        <p role="status" className="text-sm font-semibold tabular-nums">
          {"falta" in troco ? faltaEmDinheiro(troco.falta) : `Troco: ${formatCents(troco.troco)}`}
        </p>
      ) : null}
    </div>
  );
}
