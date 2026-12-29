import { useCallback } from "react";
import { useServerFn } from "@tanstack/react-start";
import { faltaSenhaNova } from "@/lib/conta/segundo-fator.functions";

/**
 * Depois de o segundo fator sair: se a conta estava sendo recuperada, leva à senha nova e devolve true. Sem resposta, leva também:
 * trocar a senha não faz mal, e seguir com a que vazou faz.
 */
export function useExigirSenhaNova(): () => Promise<boolean> {
  const ver = useServerFn(faltaSenhaNova);
  return useCallback(async () => {
    const falta = await ver().catch(() => true);
    if (falta) window.location.replace("/reset-password?nova=1");
    return falta;
  }, [ver]);
}
