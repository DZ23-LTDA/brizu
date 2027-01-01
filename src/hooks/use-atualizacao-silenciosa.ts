import { useCallback, useEffect, useRef } from "react";

/**
 * Atualização pedida pela pessoa (puxar ou botão): quem carrega a tela pergunta se há pedido
 * em andamento, para não trocar a lista por um "carregando", e avisa como terminou.
 */
export function useAtualizacaoSilenciosa(recarregar: () => void) {
  const espera = useRef<Array<(ok: boolean) => void>>([]);

  const terminar = useCallback((ok: boolean) => {
    const pedidos = espera.current;
    espera.current = [];
    for (const responder of pedidos) responder(ok);
  }, []);
  useEffect(() => () => terminar(false), [terminar]);

  const emAndamento = useCallback(() => espera.current.length > 0, []);
  const atualizar = () =>
    new Promise<boolean>((responder) => {
      espera.current.push(responder);
      recarregar();
    });

  return { atualizar, emAndamento, terminar };
}
