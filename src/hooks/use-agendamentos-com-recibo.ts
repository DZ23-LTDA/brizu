import { useEffect, useState } from "react";

import { agendamentosComRecibo, agendamentosComSessao } from "@/lib/cliente/recibo";

/** Quais destes agendamentos têm recibo: uma leitura só para a lista inteira. */
export function useAgendamentosComRecibo(ids: string[]): Set<string> {
  return useConjunto(ids, agendamentosComRecibo);
}

/** Quais têm comprovante de sessão de pacote. */
export function useAgendamentosComSessao(ids: string[]): Set<string> {
  return useConjunto(ids, agendamentosComSessao);
}

function useConjunto(ids: string[], ler: (ids: string[]) => Promise<Set<string>>): Set<string> {
  const [com, setCom] = useState<Set<string>>(new Set());
  const chave = ids.join(",");
  useEffect(() => {
    let vivo = true;
    if (!chave) {
      setCom(new Set());
      return;
    }
    void ler(chave.split(",")).then((conjunto) => {
      if (vivo) setCom(conjunto);
    });
    return () => {
      vivo = false;
    };
  }, [chave, ler]);
  return com;
}
