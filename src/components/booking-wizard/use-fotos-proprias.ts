import { useEffect, useState } from "react";
import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";
import { urlDaFotoPropria } from "@/lib/conta/foto-de-perfil-url";
import { logger } from "@/lib/infra/logger";

/**
 * Fotos que os próprios profissionais puseram, lidas da mesma visão pública que a
 * vitrine usa (só quem aparece na página da loja). `null` enquanto não chegam,
 * para não baixar a foto da gerência e trocar logo depois. Falha de leitura não
 * trava nada: vale a foto da gerência. O cliente vem pelo carregador sob demanda:
 * um import estático dele punha o supabase-js (~43 KB br) na carga inicial do
 * /agendar, antes do primeiro toque (dimensão 5, F5).
 */
export function useFotosProprias(shopId: string): Record<string, string> | null {
  const [fotos, setFotos] = useState<{ loja: string; urls: Record<string, string> } | null>(null);
  useEffect(() => {
    let cancelado = false;
    void (async () => {
      const urls: Record<string, string> = {};
      try {
        const supabase = await carregarSupabase();
        const { data, error } = await supabase
          .from("public_professionals")
          .select("id,foto_propria")
          .eq("shop_id", shopId);
        if (error) throw error;
        for (const linha of data ?? []) {
          const url = urlDaFotoPropria(linha.foto_propria);
          if (linha.id && url) urls[linha.id] = url;
        }
      } catch (e) {
        logger.warn("[agendar] fotos próprias não lidas", e);
      }
      if (!cancelado) setFotos({ loja: shopId, urls });
    })();
    return () => {
      cancelado = true;
    };
  }, [shopId]);
  return fotos?.loja === shopId ? fotos.urls : null;
}
