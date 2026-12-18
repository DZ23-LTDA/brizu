import * as React from "react";

/**
 * Devolve o foco ao elemento que abriu um diálogo, folha ou alerta (WCAG 2.4.3).
 *
 * O Radix só devolve o foco a um `DialogTrigger`. A maioria dos diálogos do
 * produto é aberta por um botão comum (`onClick` que muda um estado), sem
 * gatilho: ao fechar, o foco caía no <body> e quem navega por teclado ou leitor
 * de tela voltava ao início da página.
 *
 * Os três componentes de base (ui/dialog, ui/alert-dialog e ui/sheet) usam este
 * gancho: todo diálogo do produto herda, sem remendo por tela. Havendo gatilho,
 * quem devolve o foco é o próprio Radix.
 *
 * Uso: renderizar `origem` DENTRO do conteúdo e passar `onCloseAutoFocus` a ele.
 */

export function useDevolverFoco(onCloseAutoFocus?: (evento: Event) => void) {
  const quemAbriu = React.useRef<Element | null>(null);
  const guardar = React.useCallback((elemento: Element | null) => {
    quemAbriu.current = elemento;
  }, []);

  return {
    origem: React.createElement(GuardaOrigem, { guardar }),
    onCloseAutoFocus(evento: Event) {
      // a tela pode ter escolhido outro destino (preventDefault): vale o dela
      onCloseAutoFocus?.(evento);
      const alvo = quemAbriu.current;
      if (evento.defaultPrevented || temGatilho(evento.target)) return;
      // sem origem útil (body, nó que saiu da página): fica o comportamento padrão
      if (!(alvo instanceof HTMLElement) || alvo === document.body || !alvo.isConnected) return;
      evento.preventDefault();
      alvo.focus();
    },
  };
}

/**
 * Guarda quem tinha o foco na PRIMEIRA renderização do conteúdo: antes de ele
 * entrar na página, portanto antes de um `autoFocus` de dentro levar o foco.
 */
function GuardaOrigem({ guardar }: { guardar: (elemento: Element | null) => void }) {
  const [origem] = React.useState(() =>
    typeof document === "undefined" ? null : document.activeElement,
  );
  React.useLayoutEffect(() => guardar(origem), [guardar, origem]);
  return null;
}

/**
 * Há um gatilho do Radix para este conteúdo? Ele aponta o conteúdo por
 * `aria-controls`. Nesse caso o Radix sabe quem abriu mesmo quando o clique não
 * deu foco ao botão (Safari), e o elemento guardado aqui seria o errado.
 */
function temGatilho(conteudo: EventTarget | null): boolean {
  if (!(conteudo instanceof Element) || !conteudo.id) return false;
  return Array.from(document.querySelectorAll("[aria-controls]")).some(
    (elemento) => elemento.getAttribute("aria-controls") === conteudo.id,
  );
}
