import { useEffect, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";

export type ObservacoesDoCliente = {
  /** texto por id do agendamento */
  textos: Map<string, string>;
  falhou: boolean;
};

/** O que os clientes escreveram ao agendar, numa leitura só. A RLS dá só à equipe. */
export function useObservacoesDoCliente(ids: string[]): ObservacoesDoCliente {
  const [lido, setLido] = useState<ObservacoesDoCliente & { chave: string }>({
    chave: "",
    textos: new Map(),
    falhou: false,
  });
  // a ordem da lista muda com a situação do horário: não é motivo para ler de novo
  const chave = [...ids].sort().join(",");
  useEffect(() => {
    if (!chave) return;
    let cancelado = false;
    const falhar = (motivo: unknown) => {
      logger.warn("observacoes do cliente indisponiveis", motivo);
      if (!cancelado) setLido({ chave, textos: new Map(), falhou: true });
    };
    void supabase
      .from("brizu_observacoes_do_cliente")
      .select("appointment_id, texto")
      .in("appointment_id", chave.split(","))
      .then(({ data, error }) => {
        if (error) return falhar(error.code);
        if (cancelado) return;
        const textos = new Map((data ?? []).map((o) => [o.appointment_id, o.texto]));
        setLido({ chave, textos, falhou: false });
      }, falhar);
    return () => {
      cancelado = true;
    };
  }, [chave]);
  // enquanto relê, o texto já lido fica na tela (é por horário); a falha antiga não
  return lido.chave === chave ? lido : { textos: lido.textos, falhou: false };
}
