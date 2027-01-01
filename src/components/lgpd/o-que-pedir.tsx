import { useId } from "react";

import {
  CAMPOS_DA_CORRECAO,
  TIPOS_DE_PEDIDO,
  type CampoDaCorrecao,
  type OQuePedir,
} from "@/lib/lgpd/correcao";

/** Apagar ou corrigir; na correção, o que está errado. `pergunta` muda entre a página pública e o balcão. */
export function EscolhaDoPedido({
  pergunta,
  valor,
  onMudar,
  disabled,
}: {
  pergunta: string;
  valor: OQuePedir;
  onMudar: (p: OQuePedir) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const marcar = (campo: CampoDaCorrecao, sim: boolean) =>
    onMudar({
      ...valor,
      campos: sim ? [...valor.campos, campo] : valor.campos.filter((c) => c !== campo),
    });
  return (
    <div className="grid gap-4 text-sm">
      <fieldset disabled={disabled} className="min-w-0">
        <legend className="font-medium">{pergunta}</legend>
        {TIPOS_DE_PEDIDO.map((t) => (
          <label key={t.valor} className="flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name={id}
              className="h-5 w-5 shrink-0"
              checked={valor.tipo === t.valor}
              onChange={() => onMudar({ tipo: t.valor, campos: [] })}
            />
            {t.texto}
          </label>
        ))}
      </fieldset>
      {valor.tipo === "correcao" && (
        <fieldset disabled={disabled} className="min-w-0">
          <legend className="font-medium">O que está errado?</legend>
          {CAMPOS_DA_CORRECAO.map((c) => (
            <label key={c.valor} className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0"
                checked={valor.campos.includes(c.valor)}
                onChange={(e) => marcar(c.valor, e.target.checked)}
              />
              {c.texto}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
