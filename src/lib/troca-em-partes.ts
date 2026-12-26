/**
 * A troca em partes das fontes adiadas (E4c e E4d), fora do bundle da raiz: só
 * as páginas que adiam as fontes no celular a usam (a home e as funcionalidades,
 * PAGINAS_COM_FONTES_ADIADAS_NO_CELULAR), e carregarFontesAdiadas a pede por
 * import() junto com as fontes, depois do load e da reserva. O /agendar troca de
 * uma vez (trocaEmPartes) e as outras rotas não trocam nada: nenhuma delas baixa
 * este módulo nem o src/lib/blocos-da-troca.ts.
 */

import { arvoreDoDocumento, particionarBlocos } from "./blocos-da-troca";
import {
  ATRIBUTO_FONTES,
  familiasNaReserva,
  fontesNaReserva,
  lembrarACarga,
  valorDoAtributo,
  type Ambiente,
  type Familia,
  type JanelaDaTroca,
  type ResultadoDasFontes,
} from "./fontes-adiadas";

/**
 * A Inter entra por blocos (E4d): trocá-la de uma vez (tirar a marca do <html>)
 * recalculava estilo e layout de todo elemento que herda a fonte do body, numa
 * tarefa longa de 84 a 128 ms com a CPU 4x (e2e fontes-adiadas, linha
 * [fontes-tarefas-longas], run 51247747789). Agora cada bloco da página
 * (src/lib/blocos-da-troca.ts) recebe este atributo numa tarefa própria, a
 * primeira tela antes, e o CSS dá a Inter a ele; quando a marca sai, só muda o
 * que ficou fora de todo bloco. Depois, o atributo sai de cada bloco, também um
 * por tarefa: a troca termina sem deixar rastro no DOM.
 */
export const ATRIBUTO_BLOCO_PRONTO = "data-fonte-pronta";
/**
 * Teto de passos da troca por blocos: numa página que não para de crescer
 * (lista que carrega mais itens), a troca não segue para sempre; o que faltar
 * entra quando a marca sai.
 */
export const PASSOS_DA_TROCA = 40;

/**
 * Teto de cada espera entre trocas: o atraso pedido ao setTimeout que corre ao
 * lado do quadro e do ocioso, porque aba em segundo plano não pinta nem fica
 * ociosa. Não é um limite de tempo de relógio: lá o próprio setTimeout é
 * estrangulado pelo navegador (no Chrome, até um disparo por minuto), então o
 * estado do meio pode durar mais; quando a aba volta, quadro e timers voltam a
 * correr e a troca termina. O layout não sofre: a reserva métrica segue valendo.
 */
export const TETO_DA_TROCA_MS = 1_000;

/**
 * Resolve no primeiro que vier: o passo pedido ou o teto. O passo devolve como
 * se cancelar, e quem chegar primeiro cancela o outro.
 */
function comTeto(
  janela: JanelaDaTroca,
  iniciar: (pronto: () => void) => () => void,
): Promise<void> {
  return new Promise((resolve) => {
    let feito = false;
    const passo: { cancelar?: () => void } = {};
    const pronto = () => {
      if (feito) return;
      feito = true;
      janela.clearTimeout(teto);
      passo.cancelar?.();
      resolve();
    };
    const teto = janela.setTimeout(pronto, TETO_DA_TROCA_MS);
    passo.cancelar = iniciar(pronto);
  });
}

/** O navegador ocioso (a troca fora do trabalho da página), com teto. */
function ocioso(janela: JanelaDaTroca): Promise<void> {
  return comTeto(janela, (pronto) => {
    if (janela.requestIdleCallback) {
      const id = janela.requestIdleCallback(pronto, { timeout: TETO_DA_TROCA_MS });
      return () => janela.cancelIdleCallback?.(id);
    }
    const id = janela.setTimeout(pronto, 0);
    return () => janela.clearTimeout(id);
  });
}

/**
 * O próximo quadro, com teto: o requestAnimationFrame roda antes da pintura
 * dele, e o ocioso que vem depois cai depois dela, então a troca anterior já
 * foi desenhada numa tarefa à parte.
 */
function proximoQuadro(janela: JanelaDaTroca): Promise<void> {
  return comTeto(janela, (pronto) => {
    const id = janela.requestAnimationFrame(pronto);
    return () => janela.cancelAnimationFrame?.(id);
  });
}

/**
 * Troca as famílias que estão na reserva uma de cada vez (a Sora, depois a Inter
 * por blocos), cada passo num ocioso próprio e com um quadro entre um passo e o
 * seguinte. As cargas já vêm pedidas, na ordem da troca.
 */
export async function trocarEmPartes(
  ambiente: Ambiente,
  cargas: Map<Familia, Promise<boolean>>,
): Promise<ResultadoDasFontes> {
  const passo = { trocou: false };
  const esperarAVez = async () => {
    if (passo.trocou) await proximoQuadro(ambiente.janela);
    await ocioso(ambiente.janela);
    passo.trocou = true;
  };
  // os blocos de cada passo, na ordem: a limpeza tira um passo por vez
  const marcados: Element[][] = [];
  try {
    return await trocar(ambiente, cargas, esperarAVez, marcados);
  } finally {
    // a limpeza segue sozinha, sem segurar o resultado (a carga termina quando
    // a marca sai, e o cache já foi gravado)
    void limparBlocos(marcados, esperarAVez);
  }
}

/**
 * Tira o atributo dos blocos, um passo da troca por vez (no máximo
 * PASSOS_DA_TROCA), como entraram. Quando chega aqui, a Inter já saiu da
 * reserva (ou a marca saiu por fora): sem a marca a regra do atributo não vale,
 * e tirá-lo não muda a fonte de nada.
 */
async function limparBlocos(
  marcados: readonly (readonly Element[])[],
  esperarAVez: () => Promise<void>,
) {
  for (const passo of marcados) {
    await esperarAVez();
    for (const bloco of passo) bloco.removeAttribute(ATRIBUTO_BLOCO_PRONTO);
  }
}

/** A partição da troca guardada entre passos, com os candidatos de quando foi feita. */
interface PlanoDaTroca {
  candidatos: readonly Element[];
  passos: Element[][];
}

/**
 * O próximo passo da troca. A partição (contar e medir os blocos) é feita uma
 * vez e reaproveitada; a cada passo só os candidatos são relidos do DOM de
 * agora, e se mudaram (navegação no cliente, o React trocou o nó, conteúdo que
 * chegou depois) ou um bloco do passo saiu do documento, a partição é refeita:
 * quem já foi marcado (e o que está dentro dele) não volta, e o que entrou
 * entra.
 */
function proximoPassoDaTroca(
  ambiente: Ambiente,
  marcados: readonly (readonly Element[])[],
  plano: { atual: PlanoDaTroca | null },
): Element[] {
  const arvore = arvoreDoDocumento(ambiente.documento);
  if (!arvore) return [];
  const candidatos = arvore.candidatos();
  const guardado = plano.atual;
  const mesmos =
    guardado !== null &&
    guardado.candidatos.length === candidatos.length &&
    guardado.candidatos.every((no, i) => no === candidatos[i]);
  const seguinte = mesmos ? guardado.passos[0] : undefined;
  if (seguinte && seguinte.every((bloco) => bloco.isConnected !== false)) {
    guardado!.passos.shift();
    return seguinte;
  }
  const passos = particionarBlocos(
    { ...arvore, candidatos: () => candidatos },
    ambiente.janela.innerHeight ?? 0,
    marcados.flat(),
  );
  plano.atual = { candidatos, passos: passos.slice(1) };
  return passos[0] ?? [];
}

async function trocar(
  ambiente: Ambiente,
  cargas: Map<Familia, Promise<boolean>>,
  esperarAVez: () => Promise<void>,
  marcados: Element[][],
): Promise<ResultadoDasFontes> {
  const plano: { atual: PlanoDaTroca | null } = { atual: null };
  const raiz = ambiente.documento.documentElement;
  const naReserva = (familia: Familia) =>
    familiasNaReserva(raiz.getAttribute(ATRIBUTO_FONTES)).includes(familia);
  let falhou = false;
  for (const [familia, carga] of cargas) {
    if (!(await carga)) {
      falhou = true; // fica na reserva, e a outra entra
      continue;
    }
    // sem acesso ao DOM (documento de teste), nenhum bloco: a Inter troca de uma vez
    if (familia === "inter" && arvoreDoDocumento(ambiente.documento))
      for (let passos = 0; passos < PASSOS_DA_TROCA; passos++) {
        await esperarAVez();
        // relida a cada passo: se a marca saiu no meio (navegação para uma
        // página sem adiamento), para
        if (!naReserva("inter")) break;
        // lido depois da espera (o quadro já desenhou o passo anterior, o layout
        // está em dia): a página pode ter mudado nela
        const passo = proximoPassoDaTroca(ambiente, marcados, plano);
        if (passo.length === 0) break;
        for (const bloco of passo) bloco.setAttribute(ATRIBUTO_BLOCO_PRONTO, "");
        marcados.push(passo);
      }
    await esperarAVez();
    // relido na hora: se a marca saiu no meio (navegação para uma página sem
    // adiamento), não volta; a troca só tira famílias da reserva
    const agora = familiasNaReserva(raiz.getAttribute(ATRIBUTO_FONTES));
    if (agora.length === 0) return "sem-adiamento";
    const proximo = valorDoAtributo(agora.filter((f) => f !== familia));
    if (proximo === null) raiz.removeAttribute(ATRIBUTO_FONTES);
    else raiz.setAttribute(ATRIBUTO_FONTES, proximo);
  }
  // falha decidida pela carga, não pelo atributo: se a marca sumiu por fora
  // (rede de segurança, navegação) enquanto uma família falhava, nada de
  // "carregou", e o aparelho não lembra fontes que não chegaram
  if (falhou || fontesNaReserva(raiz)) return "falhou";
  return lembrarACarga(ambiente);
}
