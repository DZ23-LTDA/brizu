import { frasesDaMudanca } from "@/lib/plataforma/mudanca-do-suporte";

/** Num registro 'support.change', o que o suporte mudou: tabela, campos e linha. Nos outros, nada. */
export function MudancaDoSuporte({
  registro,
}: {
  registro: { action: string; metadata: unknown };
}) {
  if (registro.action !== "support.change") return null;
  const frases = frasesDaMudanca(registro.metadata) ?? [
    "Registro incompleto: não dá para saber o que mudou.",
  ];
  return (
    <ul className="mt-1 min-w-56 space-y-0.5 text-xs">
      {frases.map((frase) => (
        <li key={frase} className="break-words">
          {frase}
        </li>
      ))}
    </ul>
  );
}
