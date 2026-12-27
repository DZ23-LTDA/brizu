import { useId, type ReactNode } from "react";

import {
  gruposParaEscolher,
  NOTA_RAMO_FORA_DA_VITRINE,
  ramoNaVitrine,
  type RamoId,
} from "@/lib/loja/ramos";
import { cn } from "@/lib/utils";

/** As caixas de ramo, iguais em todo lugar que pergunta o ramo. O primeiro marcado é o principal. */
export function EscolhaDeRamos({
  legenda,
  ajuda = "Pode marcar mais de um. O primeiro que você marcar vira o principal.",
  ramos,
  aoMudar,
  erro,
  desligado = false,
  colunas = "sm:grid-cols-2",
  children,
  ...resto
}: {
  legenda: string;
  ajuda?: string;
  ramos: readonly RamoId[];
  aoMudar: (ramos: RamoId[]) => void;
  erro?: string | null;
  desligado?: boolean;
  colunas?: string;
  children?: ReactNode;
  "data-testid"?: string;
}) {
  const id = useId();
  return (
    <fieldset
      className="space-y-3"
      disabled={desligado}
      aria-describedby={erro ? `${id}-erro` : undefined}
      {...resto}
    >
      <legend className="text-sm font-medium">{legenda}</legend>
      <p className="text-xs text-muted-foreground">{ajuda}</p>
      {gruposParaEscolher().map((grupo) => (
        <div key={grupo.id} className="space-y-1.5">
          <p className="text-xs font-semibold text-muted-foreground">{grupo.nome}</p>
          <div className={cn("grid grid-cols-1 gap-1.5", colunas)}>
            {grupo.ramos.map((r) => {
              const nota = ramoNaVitrine(r) ? undefined : `${id}-nota-${r.id}`;
              return (
                <div key={r.id} className="min-w-0 space-y-1">
                  <label className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-sm any-pointer-coarse:min-h-11 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                    <input
                      type="checkbox"
                      name="ramo"
                      value={r.id}
                      checked={ramos.includes(r.id)}
                      aria-describedby={nota}
                      onChange={(e) =>
                        aoMudar(
                          e.target.checked ? [...ramos, r.id] : ramos.filter((x) => x !== r.id),
                        )
                      }
                      className="h-4 w-4 shrink-0 accent-primary"
                    />
                    <span className="min-w-0 flex-1">{r.descricao}</span>
                    {ramos[0] === r.id && (
                      <span className="shrink-0 rounded bg-primary px-1.5 py-0.5 text-xs font-semibold text-primary-foreground">
                        principal
                      </span>
                    )}
                  </label>
                  {nota && (
                    <p id={nota} className="px-1 text-xs text-muted-foreground">
                      {NOTA_RAMO_FORA_DA_VITRINE}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
      {erro && (
        <p id={`${id}-erro`} role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
      {children}
    </fieldset>
  );
}
