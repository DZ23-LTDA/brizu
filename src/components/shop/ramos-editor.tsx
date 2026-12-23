import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  gruposParaEscolher,
  NOTA_RAMO_DESCONTINUADO,
  NOTA_RAMO_FORA_DA_VITRINE,
  ramoNaVitrine,
  ramoOferecido,
  ramosDaEmpresa,
  type RamoId,
} from "@/lib/loja/ramos";

/** Nota sob o ramo: descontinuado (já marcado) ou fora da vitrine; os demais não têm. */
function textoDaNota(r: Parameters<typeof ramoOferecido>[0] & Parameters<typeof ramoNaVitrine>[0]) {
  if (!ramoOferecido(r)) return NOTA_RAMO_DESCONTINUADO;
  return ramoNaVitrine(r) ? null : NOTA_RAMO_FORA_DA_VITRINE;
}

/**
 * Troca dos ramos da empresa (Ajustes > Identidade).
 *
 * Grava direto em `shops.ramos`: a política "Shops: owner update" só deixa a
 * dona alterar, e a constraint `shops_ramos_validos` recusa ramo fora da lista.
 * O primeiro marcado é o principal; desmarcar e marcar de novo muda a ordem.
 */
export function RamosEditor({
  shopId,
  ramosAtuais,
  onSalvo,
}: {
  shopId: string;
  ramosAtuais: readonly unknown[] | null | undefined;
  onSalvo?: (ramos: RamoId[]) => void;
}) {
  const [ramos, setRamos] = useState<RamoId[]>(() => ramosDaEmpresa(ramosAtuais).map((r) => r.id));
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    setRamos(ramosDaEmpresa(ramosAtuais).map((r) => r.id));
  }, [ramosAtuais]);

  const original = ramosDaEmpresa(ramosAtuais).map((r) => r.id);
  const mudou = original.join(",") !== ramos.join(",");

  async function salvar() {
    if (ramos.length === 0) {
      toast.error("Marque ao menos um ramo.");
      return;
    }
    setSalvando(true);
    const { error } = await supabase.from("shops").update({ ramos }).eq("id", shopId);
    setSalvando(false);
    if (error) {
      toast.error("Não foi possível salvar os ramos. Tente de novo.");
      return;
    }
    toast.success("Ramos atualizados.");
    onSalvo?.(ramos);
  }

  return (
    <fieldset className="space-y-3" data-testid="ajustes-ramos">
      <legend className="text-sm font-medium">Ramos de atividade</legend>
      <p className="text-xs text-muted-foreground">
        Pode marcar mais de um. O primeiro marcado é o principal (aparece na sua página).
      </p>
      {gruposParaEscolher(original).map((grupo) => (
        <div key={grupo.id} className="space-y-1.5">
          <p className="text-xs font-semibold text-muted-foreground">{grupo.nome}</p>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {grupo.ramos.map((r) => (
              <div key={r.id} className="min-w-0 space-y-1">
                <label className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-sm any-pointer-coarse:min-h-11 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                  <input
                    type="checkbox"
                    name="ramo"
                    value={r.id}
                    checked={ramos.includes(r.id)}
                    aria-describedby={textoDaNota(r) ? `ajustes-nota-${r.id}` : undefined}
                    onChange={(e) =>
                      setRamos((atual) =>
                        e.target.checked ? [...atual, r.id] : atual.filter((id) => id !== r.id),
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
                {textoDaNota(r) && (
                  <p id={`ajustes-nota-${r.id}`} className="px-1 text-xs text-muted-foreground">
                    {textoDaNota(r)}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
      <Button type="button" size="sm" onClick={salvar} disabled={!mudou || salvando}>
        {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        Salvar ramos
      </Button>
    </fieldset>
  );
}
