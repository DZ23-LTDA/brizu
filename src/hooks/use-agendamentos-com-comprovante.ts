import { useEffect, useState } from "react";

import { agendamentosComComprovante } from "@/lib/cliente/comprovante";

const ESPERA_DA_SEGUNDA_TENTATIVA_MS = 3000;

/** Quais destes agendamentos têm comprovante: uma leitura só para a lista inteira. */
export function useAgendamentosComComprovante(ids: string[]): Set<string> {
  const [com, setCom] = useState<Set<string>>(new Set());
  const chave = ids.join(",");
  useEffect(() => {
    let cancelado = false;
    if (!chave) {
      setCom(new Set());
      return;
    }
    const ids = chave.split(",");
    let religar: ReturnType<typeof setTimeout> | undefined;
    // o botão é um extra: se a leitura da lista falhar, tenta mais uma vez e desiste em silêncio
    // (a janela do comprovante, quando aparece, tem o seu próprio "tentar de novo")
    void agendamentosComComprovante(ids).then((conjunto) => {
      if (cancelado) return;
      if (conjunto) return setCom(conjunto);
      religar = setTimeout(() => {
        void agendamentosComComprovante(ids).then((outra) => {
          if (!cancelado && outra) setCom(outra);
        });
      }, ESPERA_DA_SEGUNDA_TENTATIVA_MS);
    });
    return () => {
      cancelado = true;
      if (religar) clearTimeout(religar);
    };
  }, [chave]);
  return com;
}
