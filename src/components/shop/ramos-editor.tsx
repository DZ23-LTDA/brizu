import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { EscolhaDeRamos } from "@/components/shop/escolha-de-ramos";
import { Button } from "@/components/ui/button";
import { avisarRamosTrocados } from "@/hooks/use-current-shop";
import { ramosDaEmpresa, type RamoId } from "@/lib/loja/ramos";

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
}: {
  shopId: string;
  ramosAtuais: readonly unknown[] | null | undefined;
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
    avisarRamosTrocados(shopId, ramos);
  }

  return (
    <EscolhaDeRamos
      legenda="Ramos de atividade"
      ajuda="Pode marcar mais de um. O primeiro marcado é o principal (aparece na sua página)."
      ramos={ramos}
      aoMudar={setRamos}
      colunas="sm:grid-cols-2 lg:grid-cols-3"
      data-testid="ajustes-ramos"
    >
      <Button type="button" size="sm" onClick={salvar} disabled={!mudou || salvando}>
        {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        Salvar ramos
      </Button>
    </EscolhaDeRamos>
  );
}
