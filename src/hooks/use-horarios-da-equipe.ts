import { useCallback, useEffect, useRef, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { semanaDasLinhas, type DiaEditavel } from "@/lib/agenda/expediente/expediente-da-semana";
import type { HorarioDeQuemAtende } from "@/lib/agenda/expediente/horario-do-profissional";

type Lidos = { loja: string; daLoja: DiaEditavel[]; equipe: HorarioDeQuemAtende[] };

/**
 * O horário do estabelecimento e o de quem atende nele (só os ativos). A gestão e a recepção recebem todos; o
 * profissional, só o dele: quem decide é o banco. `recarregar` mantém na tela o que já foi lido.
 */
export function useHorariosDaEquipe(shopId: string | null) {
  const [lidos, setLidos] = useState<Lidos | null>(null);
  const [falhou, setFalhou] = useState(false);
  const pedido = useRef(0);

  const recarregar = useCallback(async () => {
    if (!shopId) return;
    const id = ++pedido.current;
    setFalhou(false);
    const [horas, equipe] = await Promise.all([
      supabase
        .from("business_hours")
        .select("weekday, opens_at, closes_at, break_start, break_end, closed")
        .eq("shop_id", shopId),
      supabase.rpc("brizu_horarios_dos_profissionais", { _shop_id: shopId }),
    ]);
    if (id !== pedido.current) return;
    if (horas.error || equipe.error) {
      setFalhou(true);
      return;
    }
    setLidos({
      loja: shopId,
      daLoja: semanaDasLinhas(horas.data ?? []),
      equipe: ((equipe.data ?? []) as unknown as HorarioDeQuemAtende[]).filter((p) => p.ativo),
    });
  }, [shopId]);

  useEffect(() => {
    void recarregar();
  }, [recarregar]);

  // trocou de estabelecimento: o que foi lido do anterior não vale aqui
  return { lidos: lidos?.loja === shopId ? lidos : null, falhou, recarregar };
}
