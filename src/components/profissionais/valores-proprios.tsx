import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { textoDoPreco } from "@/lib/agenda/valor-do-servico";
import type { ValoresDigitados } from "@/lib/loja/valores-proprios";

/**
 * Preço e duração deste profissional num serviço. Em branco, valem os do serviço. Serviço "a
 * combinar" não tem preço para ninguém: só a duração.
 */
export function ValoresProprios({
  servico,
  valores,
  onMudar,
}: {
  servico: { name: string; price: number; duration_minutes: number; preco_tipo: string };
  valores: ValoresDigitados;
  onMudar: (valores: ValoresDigitados) => void;
}) {
  const id = useId();
  const doServico = `${textoDoPreco(servico.price, servico.preco_tipo)}, ${servico.duration_minutes} min`;
  return (
    <details open={Boolean(valores.preco || valores.duracao) || undefined} className="ml-6">
      <summary className="cursor-pointer text-sm text-muted-foreground any-pointer-coarse:py-2.5">
        Preço e tempo próprios
        <span className="sr-only"> em {servico.name}</span>
      </summary>
      <div className="mt-2 grid gap-2">
        <p className="text-xs text-muted-foreground">Em branco, vale o do serviço ({doServico}).</p>
        <div className="grid grid-cols-2 gap-3">
          {servico.preco_tipo !== "a_combinar" && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-preco`}>Preço (R$)</Label>
              <Input
                id={`${id}-preco`}
                inputMode="decimal"
                autoComplete="off"
                value={valores.preco}
                onChange={(e) => onMudar({ ...valores, preco: e.target.value })}
              />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-duracao`}>Duração (min)</Label>
            <Input
              id={`${id}-duracao`}
              inputMode="numeric"
              autoComplete="off"
              value={valores.duracao}
              onChange={(e) => onMudar({ ...valores, duracao: e.target.value })}
            />
          </div>
        </div>
      </div>
    </details>
  );
}
