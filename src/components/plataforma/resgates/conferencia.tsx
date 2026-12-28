import { useId } from "react";

import { MINIMO_DA_LISTA, type Conferido } from "@/components/plataforma/resgates/dados";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** O que a plataforma viu antes de devolver uma conta a alguém. Documento não sobe: fica só o que foi conferido. */
export function Conferencia({
  lista,
  valor,
  onMudar,
}: {
  lista: string[];
  valor: Conferido;
  onMudar: (c: Conferido) => void;
}) {
  const id = useId();
  const faltam = MINIMO_DA_LISTA - lista.length;
  if (faltam > 0) {
    return (
      <p className="text-sm text-destructive">
        {lista.length === 0
          ? `A lista do que conferir está vazia. Escreva pelo menos ${MINIMO_DA_LISTA} itens para poder aprovar.`
          : `A lista do que conferir tem poucos itens: ${faltam === 1 ? "falta 1" : `faltam ${faltam}`} para poder aprovar.`}{" "}
        <a
          href="#lista-itens"
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
        >
          Completar a lista
        </a>
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">O que você conferiu</legend>
        {lista.map((item, n) => (
          <div key={item} className="flex min-h-11 items-center gap-3">
            <Checkbox
              id={`${id}-${n}`}
              checked={valor.itens.includes(item)}
              onCheckedChange={(sim) =>
                onMudar({
                  ...valor,
                  itens: sim ? [...valor.itens, item] : valor.itens.filter((i) => i !== item),
                })
              }
            />
            <Label
              htmlFor={`${id}-${n}`}
              className="flex min-h-11 items-center font-normal leading-snug"
            >
              {item}
            </Label>
          </div>
        ))}
      </fieldset>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-motivo`}>Como a pessoa provou quem é</Label>
        <Textarea
          id={`${id}-motivo`}
          value={valor.motivo}
          maxLength={1000}
          onChange={(e) => onMudar({ ...valor, motivo: e.target.value })}
          aria-describedby={`${id}-motivo-ajuda`}
        />
        <p id={`${id}-motivo-ajuda`} className="text-xs text-muted-foreground">
          Pelo menos 10 letras. Não escreva número de documento.
        </p>
      </div>
    </div>
  );
}
