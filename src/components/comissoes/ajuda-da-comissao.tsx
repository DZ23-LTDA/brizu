import { useEffect, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { fraseDaComissao } from "@/lib/financeiro/sem-comissao";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/** Embaixo do campo de comissão do serviço: qual percentual vai valer (20261124003516). */
export function AjudaDaComissao({
  loja,
  percentual,
}: {
  loja: string | null;
  percentual: number | null | undefined;
}) {
  // nulo: ainda lendo, ou a leitura falhou. Aí a frase não cita número nenhum
  const [daEquipe, setDaEquipe] = useState<number[] | null>(null);
  useEffect(() => {
    if (!loja) return;
    let saiu = false;
    setDaEquipe(null);
    void (async () => {
      const [ativos, taxas] = await Promise.all([
        supabase.from("professionals").select("id").eq("shop_id", loja).eq("active", true),
        supabase.rpc("brizu_comissao_dos_profissionais", { _shop_id: loja }),
      ]);
      if (saiu) return;
      const erro = ativos.error ?? taxas.error;
      if (erro) {
        logger.warn("Serviços: não deu para ler o percentual da equipe", resumoDoErro(erro));
        return;
      }
      const ids = new Set((ativos.data ?? []).map((p) => p.id));
      setDaEquipe(
        (taxas.data ?? [])
          .filter((t) => ids.has(t.professional_id))
          .map((t) => Number(t.commission_pct)),
      );
    })();
    return () => {
      saiu = true;
    };
  }, [loja]);

  return <>{fraseDaComissao(percentual, daEquipe)}</>;
}
