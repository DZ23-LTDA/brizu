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
 * AVISO SOBRE AVISO. Um aviso que abre logo depois de outro fechar (a agenda faz
 * isso: "fora do expediente" e depois o conflito do Google) pode montar ANTES de
 * o Radix devolver o foco do primeiro ao diálogo de baixo. Aí a origem lida na
 * primeira renderização é o <body> (ou um botão do aviso que está saindo) e, ao
 * fechar, o foco ia para o <body>: quem usa teclado ou leitor de tela perdia o
 * lugar na tela. Quando a origem não serve (body, nó fora da página, nó
 * desabilitado, nó dentro de um diálogo que está fechando), cai para o ÚLTIMO
 * elemento focado dentro de um diálogo que JÁ estava aberto quando este montou e
 * continua aberto: o diálogo de baixo (diálogo sem relação não vale). Sem diálogo aberto por
 * baixo, nada muda: vale o padrão do Radix, como antes. Quem devolve continua
 * sendo UMA só: este gancho chama preventDefault e foca; a devolução do Radix só
 * roda se o evento não foi cancelado, então as duas não disputam.
 *
 * Uso: renderizar `origem` DENTRO do conteúdo e passar `onCloseAutoFocus` a ele.
 */

export function useDevolverFoco(onCloseAutoFocus?: (evento: Event) => void) {
  const quemAbriu = React.useRef<Element | null>(null);
  // os diálogos que já estavam abertos quando este montou: o "de baixo" (só deles vale o plano B)
  const debaixo = React.useRef<Element[]>([]);
  const guardar = React.useCallback((elemento: Element | null, abertosAntes: Element[]) => {
    quemAbriu.current = elemento;
    debaixo.current = abertosAntes;
  }, []);

  return {
    origem: React.createElement(GuardaOrigem, { guardar }),
    onCloseAutoFocus(evento: Event) {
      // a tela pode ter escolhido outro destino (preventDefault): vale o dela
      onCloseAutoFocus?.(evento);
      if (evento.defaultPrevented || temGatilho(evento.target)) return;
      const conteudo = evento.target instanceof Element ? evento.target : null;
      const alvo = quemAbriu.current;
      // a origem serve? senão, o diálogo de baixo; sem nenhum dos dois fica o padrão do Radix. Um diálogo que
      // está por cima trava o foco e devolve ao dele: pedir e deixar para ele é o comportamento certo
      const destino = serve(alvo, conteudo)
        ? alvo
        : focadosNoDialogoDeBaixo(conteudo, debaixo.current)[0];
      if (!destino) return;
      evento.preventDefault();
      destino.focus();
    },
  };
}

/**
 * Guarda quem tinha o foco na PRIMEIRA renderização do conteúdo: antes de ele
 * entrar na página, portanto antes de um `autoFocus` de dentro levar o foco.
 */
function GuardaOrigem({
  guardar,
}: {
  guardar: (elemento: Element | null, abertosAntes: Element[]) => void;
}) {
  // na primeira renderização o conteúdo ainda não está na página: o diálogo mais de cima que estiver aberto agora
  // (o último na página: os portais entram em ordem) é o "de baixo"; um modal esconde e trava os demais
  const [guardado] = React.useState(() =>
    typeof document === "undefined"
      ? { origem: null, abertosAntes: [] as Element[] }
      : {
          origem: document.activeElement,
          abertosAntes: Array.from(document.querySelectorAll(SOBREPOSTOS)).filter(
            (sobreposto) => sobreposto.getAttribute("data-state") === "open",
          ),
        },
  );
  // depois do commit, só os que continuam na página (um que saiu no mesmo commit não é o de baixo): o mais de cima
  React.useLayoutEffect(
    () =>
      guardar(
        guardado.origem,
        guardado.abertosAntes
          .filter(
            (sobreposto) =>
              sobreposto.isConnected && sobreposto.getAttribute("data-state") === "open",
          )
          .slice(-1),
      ),
    [guardar, guardado],
  );
  // enquanto houver diálogo montado, lembra os últimos focados (para o aviso sobre aviso)
  React.useLayoutEffect(acompanharFoco, []);
  return null;
}

const SOBREPOSTOS = '[role="dialog"], [role="alertdialog"]';
const TAMANHO_DO_HISTORICO = 16;
/** Últimos elementos que receberam foco, do mais antigo ao mais novo (só enquanto há diálogo montado). */
const historico: HTMLElement[] = [];
let dialogosMontados = 0;

function lembrar(elemento: EventTarget | null) {
  if (!(elemento instanceof HTMLElement) || elemento === document.body) return;
  const antes = historico.indexOf(elemento);
  if (antes >= 0) historico.splice(antes, 1);
  historico.push(elemento);
  if (historico.length > TAMANHO_DO_HISTORICO) historico.shift();
}

function aoFocar(evento: Event) {
  lembrar(evento.target);
}

function acompanharFoco(): () => void {
  if (dialogosMontados++ === 0) {
    document.addEventListener("focusin", aoFocar, true);
    lembrar(document.activeElement);
  }
  return () => {
    if (--dialogosMontados === 0) {
      document.removeEventListener("focusin", aoFocar, true);
      historico.length = 0;
    }
  };
}

const FECHANDO = '[role="dialog"][data-state="closed"], [role="alertdialog"][data-state="closed"]';

/**
 * O elemento aparece na tela (nem ele nem um ancestral com display: none, nem ele com visibility: hidden)? Esconder
 * só por CSS não deixa rastro em atributo, e focar o que não aparece é um no-op que, depois do preventDefault, deixa
 * o foco no <body>. Roda só ao fechar um diálogo, sobre poucos candidatos: usa o checkVisibility nativo (do navegador)
 * quando existe e, sem ele, sobe pelos ancestrais com getComputedStyle (é o caminho do jsdom).
 * Elemento com display: contents NÃO tem caixa e o navegador não o deixa receber foco (medido no Chrome 156: focus()
 * não pega e checkVisibility dá false): rejeitar é o certo; um filho de um ancestral display: contents aparece.
 */
function aparece(elemento: HTMLElement): boolean {
  if (typeof elemento.checkVisibility === "function") {
    // as duas chaves: `checkVisibilityCSS` é o nome do primeiro lançamento, que ignora a outra (chave que o navegador
    // não conhece é ignorada); sem uma delas, visibility: hidden passaria como visível
    return elemento.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true });
  }
  for (let no: Element | null = elemento; no; no = no.parentElement) {
    const estilo = getComputedStyle(no);
    if (estilo.display === "none" || estilo.contentVisibility === "hidden") return false;
    // visibility herda: basta o próprio elemento
    if (no === elemento && (estilo.visibility === "hidden" || estilo.visibility === "collapse")) {
      return false;
    }
  }
  return true;
}

/**
 * O elemento serve de destino? Na página, fora do conteúdo que fecha, habilitado, visível a quem navega
 * (sem [hidden] nem [inert] acima, nem escondido por CSS) e fora de qualquer diálogo que já esteja fechando.
 */
function serve(elemento: Element | null, conteudo: Element | null): elemento is HTMLElement {
  if (!(elemento instanceof HTMLElement) || elemento === document.body || !elemento.isConnected) {
    return false;
  }
  if (conteudo?.contains(elemento)) return false;
  if (elemento.matches(":disabled")) return false; // inclui o que está num <fieldset disabled>
  if (elemento.closest(`${FECHANDO}, [inert], [hidden]`) !== null) return false;
  return aparece(elemento);
}

/**
 * Os elementos focados dentro do diálogo que estava aberto por baixo e continua aberto, do mais recente ao mais
 * antigo. Diálogo que não era o mais de cima quando este montou não entra.
 */
function focadosNoDialogoDeBaixo(conteudo: Element | null, debaixo: Element[]): HTMLElement[] {
  const abertos = debaixo.filter(
    (dialogo) => dialogo.isConnected && dialogo.getAttribute("data-state") === "open",
  );
  return historico
    .filter((candidato) => serve(candidato, conteudo) && abertos.some((d) => d.contains(candidato)))
    .reverse();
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
