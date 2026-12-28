import { useCallback, useRef } from "react";

/**
 * A chave de um pedido de dinheiro. O mesmo conteúdo repete a chave, e o banco não grava de novo quando a resposta se
 * perdeu no caminho; conteúdo novo é outro pedido. `feito` depois do sucesso: o próximo igual é outro de verdade.
 */
export function useChaveDoPedido() {
  const atual = useRef<{ conteudo: string; chave: string } | null>(null);
  const chaveDe = useCallback((conteudo: unknown) => {
    const texto = JSON.stringify(conteudo);
    if (atual.current?.conteudo !== texto)
      atual.current = { conteudo: texto, chave: crypto.randomUUID() };
    return atual.current.chave;
  }, []);
  const feito = useCallback(() => {
    atual.current = null;
  }, []);
  return { chaveDe, feito };
}
