import { useCallback, useEffect, useRef } from "react";

/**
 * Variável CSS com a altura real do cabeçalho fixo do painel. O cabeçalho quebra em duas
 * linhas em telas estreitas, então um valor fixo deixa o aviso (toast) cobrir a segunda
 * linha. Os avisos leem esta variável; fora do painel ela não existe e vale o padrão do sonner.
 */
export const VARIAVEL_ALTURA_CABECALHO = "--altura-cabecalho";

/** Publica a altura de `elemento` na raiz e acompanha as mudanças; devolve a limpeza. */
function observarAltura(elemento: HTMLElement): () => void {
  const raiz = document.documentElement;
  const aplicar = () =>
    raiz.style.setProperty(VARIAVEL_ALTURA_CABECALHO, `${elemento.offsetHeight}px`);
  aplicar();
  // jsdom e navegadores antigos podem não ter ResizeObserver: a altura inicial já vale
  const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(aplicar);
  observador?.observe(elemento);
  return () => {
    observador?.disconnect();
    raiz.style.removeProperty(VARIAVEL_ALTURA_CABECALHO);
  };
}

/**
 * Ref de callback para o cabeçalho. Usa callback (e não um ref de objeto com useEffect)
 * porque o cabeçalho pode não existir no primeiro render (o layout mostra carregamento
 * antes): a medição começa quando o elemento de fato entra na tela e para quando sai.
 */
export function useAlturaDoCabecalho(): (elemento: HTMLElement | null) => void {
  const limpeza = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      limpeza.current?.();
      limpeza.current = null;
    },
    [],
  );

  return useCallback((elemento: HTMLElement | null) => {
    limpeza.current?.();
    limpeza.current = elemento ? observarAltura(elemento) : null;
  }, []);
}
