import { useId } from "react";

import { conferenciasPara, type Conferencia } from "@/lib/lgpd/conferencia";

/** A pergunta que vem antes de atender quem pediu para apagar os dados sem ter conta. */
export function ComoConferiu({
  valor,
  onMudar,
  pedidoDaPagina = false,
  disabled,
}: {
  valor: Conferencia | null;
  onMudar: (c: Conferencia) => void;
  pedidoDaPagina?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <fieldset disabled={disabled} aria-describedby={`${id}-ajuda`} className="min-w-0 text-sm">
      <legend className="font-medium">Como você conferiu que é a própria pessoa?</legend>
      {conferenciasPara(pedidoDaPagina).map((c) => (
        <label key={c.valor} className="flex min-h-11 items-center gap-2">
          <input
            type="radio"
            name={id}
            className="h-5 w-5 shrink-0"
            checked={valor === c.valor}
            onChange={() => onMudar(c.valor)}
          />
          {c.texto}
        </label>
      ))}
      <p id={`${id}-ajuda`} className="text-muted-foreground">
        Não guarde foto nem número do documento.
      </p>
    </fieldset>
  );
}
