import { useEffect, useRef, type RefObject } from "react";

/**
 * Ao trocar de etapa o botão tocado some, o foco cai no `<body>` e o leitor de
 * tela não diz nada. Leva o foco ao título da etapa nova (o último `h1`, ou `h2` com `data-titulo-da-etapa`, de
 * `area`), esperando por ele quando a etapa é carregada sob demanda. Quem já
 * levou o foco a um aviso dentro da área (`tabindex="-1"`) fica com ele.
 */
// a tela de data e horário tem dois títulos: o segundo é h2 (um h1 só por página)
const TITULOS = "h1, h2[data-titulo-da-etapa]";

export function useFocarTituloDaEtapa(area: RefObject<HTMLElement | null>, etapa: number) {
  const anterior = useRef(etapa);
  useEffect(() => {
    if (anterior.current === etapa) return;
    anterior.current = etapa;
    const raiz = area.current;
    if (!raiz) return;

    const focar = () => {
      const ativo = document.activeElement;
      // o título que este gancho focou antes também tem tabindex -1: não conta como aviso
      const emAviso = ativo && !ativo.matches(TITULOS) && ativo.getAttribute("tabindex") === "-1";
      if (emAviso && raiz.contains(ativo)) return true;
      const titulo = Array.from(raiz.querySelectorAll<HTMLElement>(TITULOS)).at(-1);
      if (!titulo) return false;
      titulo.tabIndex = -1;
      titulo.focus();
      return true;
    };
    if (focar()) return;

    const observador = new MutationObserver(() => {
      if (focar()) observador.disconnect();
    });
    observador.observe(raiz, { childList: true, subtree: true });
    return () => observador.disconnect();
  }, [area, etapa]);
}
