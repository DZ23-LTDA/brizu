import { useMemo, useRef } from "react";

/**
 * Chave de idempotência por INTENÇÃO de uma ação que mexe em saldo (ex.:
 * resgate de fidelidade): nasce na 1ª tentativa, é reaproveitada se a ação
 * falhar e for repetida (retry depois de resposta perdida, duplo clique) e só
 * muda quando a pessoa começa uma intenção nova (`nova()`: depois do sucesso
 * ou ao trocar o que está sendo feito). O servidor devolve o resultado já
 * gravado com a mesma chave, sem debitar de novo.
 */
export function useChaveDeIntencao() {
  const chave = useRef<string | null>(null);
  return useMemo(
    () => ({
      atual: () => {
        chave.current ??= globalThis.crypto.randomUUID();
        return chave.current;
      },
      nova: () => {
        chave.current = null;
      },
    }),
    [],
  );
}
