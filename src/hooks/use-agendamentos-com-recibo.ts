import { useEffect, useState } from "react";

import { agendamentosComRecibo } from "@/lib/cliente/recibo";

/** Quais destes agendamentos têm recibo: uma leitura só para a lista inteira. */
export function useAgendamentosComRecibo(ids: string[]): Set<string> {
  const [com, setCom] = useState<Set<string>>(new Set());
  const chave = ids.join(",");
  useEffect(() => {
    let vivo = true;
    if (!chave) {
      setCom(new Set());
      return;
    }
    void agendamentosComRecibo(chave.split(",")).then((conjunto) => {
      if (vivo) setCom(conjunto);
    });
    return () => {
      vivo = false;
    };
  }, [chave]);
  return com;
}
