import { useCallback, useEffect, useRef } from "react";

/**
 * Variável CSS com a altura real do cabeçalho fixo do painel. O cabeçalho quebra em duas
 * linhas em telas estreitas, então um valor fixo deixa o aviso (toast) cobrir a segunda
 * linha. Os avisos leem esta variável; fora do painel ela não existe e vale o padrão do sonner.
 */
export const VARIAVEL_ALTURA_CABECALHO = "--altura-cabecalho";

/**
 * Onde o cabeçalho termina na janela. Só difere da altura no topo da página com um aviso da conta aberto (termos,
 * número, aparelho): ele empurra o cabeçalho para baixo até a pessoa rolar.
 */
export const VARIAVEL_FIM_DO_CABECALHO = "--fim-do-cabecalho";

/** Publica as medidas de `elemento` na raiz e acompanha as mudanças; devolve a limpeza. */
function observarCabecalho(elemento: HTMLElement): () => void {
  const raiz = document.documentElement;
  // roda a cada passo da rolagem: só grava o que mudou, para o navegador não refazer o estilo da página inteira
  const gravar = (variavel: string, pontos: number) => {
    const valor = `${pontos}px`;
    if (raiz.style.getPropertyValue(variavel) !== valor) raiz.style.setProperty(variavel, valor);
  };
  const aplicar = () => {
    gravar(VARIAVEL_ALTURA_CABECALHO, elemento.offsetHeight);
    gravar(
      VARIAVEL_FIM_DO_CABECALHO,
      Math.max(0, Math.ceil(elemento.getBoundingClientRect().bottom)),
    );
  };
  aplicar();
  // jsdom e navegadores antigos podem não ter ResizeObserver: a medida inicial já vale
  const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(aplicar);
  observador?.observe(elemento);
  // o aviso que abre ou fecha muda o tamanho da página, e não o do cabeçalho
  observador?.observe(document.body);
  window.addEventListener("scroll", aplicar, { passive: true });
  return () => {
    observador?.disconnect();
    window.removeEventListener("scroll", aplicar);
    raiz.style.removeProperty(VARIAVEL_ALTURA_CABECALHO);
    raiz.style.removeProperty(VARIAVEL_FIM_DO_CABECALHO);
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
    limpeza.current = elemento ? observarCabecalho(elemento) : null;
  }, []);
}
