import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";

export type ForaDoAr = {
  suspensa: boolean;
  oculta: boolean;
  /** nulos para quem não é dona nem sócia */
  motivo_da_suspensao: string | null;
  motivo_da_ocultacao: string | null;
};

/** O que a plataforma tirou do ar neste estabelecimento: nulo = nada; undefined = ainda não se sabe, ou a consulta falhou. */
export function useForaDoAr(shopId: string | null | undefined): ForaDoAr | null | undefined {
  // preso à loja que o leu: na troca de estabelecimento o aviso do anterior some no mesmo render
  const [lido, setLido] = useState<{ loja: string; situacao: ForaDoAr | null }>();

  useEffect(() => {
    if (!shopId) return;
    let cancelado = false;
    void (async () => {
      const { data, error } = await supabase.rpc("brizu_fora_do_ar", { _shop_id: shopId });
      if (cancelado) return;
      if (error) {
        logger.warn("[fora-do-ar] situação indisponível", { erro: error.message });
        return;
      }
      const lida = data[0];
      setLido({ loja: shopId, situacao: lida?.suspensa || lida?.oculta ? lida : null });
    })();
    return () => {
      cancelado = true;
    };
  }, [shopId]);

  return lido?.loja === shopId ? lido?.situacao : undefined;
}
