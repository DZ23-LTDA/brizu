import { useId } from "react";

/** Pergunta de sim ou não sem resposta pronta: quem responde tem de escolher. */
export function SimOuNao({
  pergunta,
  dica,
  valor,
  onEscolher,
}: {
  pergunta: string;
  dica?: string;
  valor: boolean | null;
  onEscolher: (valor: boolean) => void;
}) {
  const id = useId();
  return (
    <fieldset aria-describedby={dica ? `${id}-dica` : undefined}>
      <legend className="text-sm font-medium">{pergunta}</legend>
      <div className="flex gap-5">
        {([true, false] as const).map((opcao) => (
          <label key={String(opcao)} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="radio"
              name={id}
              className="h-4 w-4 accent-primary"
              checked={valor === opcao}
              onChange={() => onEscolher(opcao)}
            />
            {opcao ? "Sim" : "Não"}
          </label>
        ))}
      </div>
      {dica && (
        <p id={`${id}-dica`} className="text-sm text-muted-foreground">
          {dica}
        </p>
      )}
    </fieldset>
  );
}
