import { useEffect, useState } from "react";

import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/** Lê ao abrir e a cada `reler`. Quem usa troca a `key` quando a loja muda. */
export function useLeitura<T>(ler: (loja: string) => Promise<T>, loja: string, oQue: string) {
  const [dados, setDados] = useState<T | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [vez, setVez] = useState(0);
  useEffect(() => {
    let saiu = false;
    setFalhou(false);
    ler(loja).then(
      (lido) => {
        if (!saiu) setDados(lido);
      },
      (e) => {
        logger.error(`Comissões: falha ao ler ${oQue}`, resumoDoErro(e));
        if (!saiu) setFalhou(true);
      },
    );
    return () => {
      saiu = true;
    };
  }, [ler, loja, oQue, vez]);
  return { dados, falhou, reler: () => setVez((n) => n + 1) };
}
