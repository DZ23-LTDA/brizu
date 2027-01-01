import { Plus, X } from "lucide-react";

import { CampoDeReais } from "@/components/campo-de-reais";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  FORMAS_DO_BALCAO,
  fraseDoResto,
  restaDistribuir,
  type Parte,
} from "@/lib/financeiro/formas-de-pagamento";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

/** Uma linha por forma, com quanto falta distribuir. Usado ao fechar a comanda e ao corrigir a forma. */
export function EditorDeFormas({
  id,
  partes,
  onPartes,
  falta,
  minimo = 1,
  disabled = false,
}: {
  id: string;
  partes: Parte[];
  onPartes: (partes: Parte[]) => void;
  /** centavos que as formas têm de somar; nulo quando a tela não sabe */
  falta: number | null;
  minimo?: number;
  disabled?: boolean;
}) {
  const mudar = (i: number, muda: Partial<Parte>) =>
    onPartes(partes.map((p, n) => (n === i ? { ...p, ...muda } : p)));
  return (
    <div className="space-y-3">
      {partes.map((p, i) => (
        <div
          key={i}
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2"
        >
          <Select
            value={p.forma}
            onValueChange={(forma) => mudar(i, { forma })}
            disabled={disabled}
          >
            <SelectTrigger id={`${id}-forma-${i}`} aria-label={`Forma ${i + 1}`}>
              <SelectValue placeholder="Forma…" />
            </SelectTrigger>
            <SelectContent>
              {FORMAS_DO_BALCAO.map((f) => (
                <SelectItem key={f} value={f}>
                  {rotuloMetodoPagamento(f)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div>
            <CampoDeReais
              id={`${id}-valor-${i}`}
              aria-label={`Valor da forma ${i + 1} (R$)`}
              placeholder="R$"
              value={p.valor}
              onValueChange={(valor) => mudar(i, { valor })}
              disabled={disabled}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Tirar a forma ${i + 1}`}
            disabled={disabled || partes.length <= minimo}
            onClick={() => onPartes(partes.filter((_, n) => n !== i))}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || partes.length >= FORMAS_DO_BALCAO.length}
          onClick={() => onPartes([...partes, { forma: "", valor: "" }])}
        >
          <Plus className="mr-1 h-4 w-4" aria-hidden="true" /> Outra forma
        </Button>
        {falta === null ? null : (
          <p role="status" className="text-sm tabular-nums">
            {fraseDoResto(restaDistribuir(partes, falta))}
          </p>
        )}
      </div>
    </div>
  );
}
