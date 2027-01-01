/**
 * Voltar da loja para a lista (R58 F0.3): "Agendar agora" recarrega a página, e a volta abriria só
 * o primeiro lote. A aba guarda só QUANTOS lotes estavam abertos e a chave da busca, que é um
 * resumo (SHA-256) dos filtros com a entrada do histórico: nada do que a pessoa digitou fica
 * legível, e abrir a mesma busca de novo começa do começo. Some ao fechar a aba. A altura da
 * rolagem não é guardada aqui: é a que o roteador já lembra de cada entrada.
 */
import { useElementScrollRestoration } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { resumoDoPedido } from "@/lib/booking-idempotency";

const GUARDADO = "brizu-lista-aberta";
/**
 * Quantos lotes a volta refaz, no máximo; acima disso, os primeiros e o botão no fim. Cinco lotes
 * são 100 lojas: a volta faz até 4 buscas, uma depois da outra, e com dia e serviço escolhidos
 * mais até 5 consultas de horário.
 */
export const MAXIMO_DE_LOTES_NA_VOLTA = 5;
const GESTOS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/** Dois quadros: no primeiro, as lojas que acabaram de chegar ainda podem não estar desenhadas. */
const depoisDeDesenhar = (fazer: () => void) =>
  requestAnimationFrame(() => requestAnimationFrame(fazer));

type Guardado = { chave: string; lotes: number };

/** O nome que o roteador dá a cada entrada do histórico; o mesmo ao voltar ou recarregar. */
function entradaDoHistorico(): string {
  const chave = (window.history.state as { __TSR_key?: unknown } | null)?.__TSR_key;
  return typeof chave === "string" ? chave : "";
}

function lotesGuardados(chave: string): number {
  try {
    const lido = JSON.parse(window.sessionStorage.getItem(GUARDADO) ?? "null") as Guardado | null;
    return lido?.chave === chave && Number.isInteger(lido.lotes) ? lido.lotes : 1;
  } catch {
    return 1; // sem armazenamento, ou valor estragado: a lista começa do começo
  }
}

function gravar(valor: Guardado): void {
  try {
    window.sessionStorage.setItem(GUARDADO, JSON.stringify(valor));
  } catch {
    // sem armazenamento: a volta só não refaz os lotes
  }
}

export function useVoltaParaALista({
  ligado,
  busca,
  lotes,
  refazer,
}: {
  /** só a lista da URL: a do perto de mim não existe mais depois de recarregar */
  ligado: boolean;
  /** os filtros da URL; só o resumo deles é guardado */
  busca: object;
  lotes: number;
  /** false = não completou */
  refazer: (quantos: number) => Promise<boolean>;
}) {
  const altura = useElementScrollRestoration({ getElement: () => window })?.scrollY;
  const vigente = useRef({ ligado, lotes });
  useEffect(() => {
    vigente.current = { ligado, lotes };
  });
  // os da montagem: outra busca remonta a tela, e a altura muda quando a pessoa sai dela
  const aoMontar = useRef({ busca, altura });

  useEffect(() => {
    if (!vigente.current.ligado) return;
    const entrada = entradaDoHistorico();
    if (!entrada) return;
    const { busca: filtros, altura: alturaDeAntes } = aoMontar.current;
    let montado = true;
    let mexeu = false;
    // só se grava com a chave pronta e a volta terminada: sair no meio dela não pode trocar o
    // guardado pelo que está pela metade
    let chave: string | null = null;
    // o que a volta garante guardar: se não se completou, a próxima tenta de novo os lotes que estavam
    // abertos; se completou, os refeitos, mesmo que a pessoa saia antes de a tela contar os novos
    let aoMenos = 1;
    const aoMexer = () => {
      mexeu = true;
    };
    const pararDeOuvir = () => {
      for (const g of GESTOS) window.removeEventListener(g, aoMexer);
    };
    for (const g of GESTOS) window.addEventListener(g, aoMexer, { passive: true });

    void (async () => {
      const resumo = await resumoDoPedido({ entrada, filtros });
      if (!montado || !resumo) return;
      const antes = lotesGuardados(resumo);
      if (antes > 1) {
        const refeitos = Math.min(antes, MAXIMO_DE_LOTES_NA_VOLTA);
        aoMenos = (await refazer(refeitos - 1)) ? refeitos : antes;
      }
      if (!montado) return;
      chave = resumo;
      // quem já rolou ou tocou na tela fica onde está; sem altura lembrada, a tela não se mexe
      if (antes <= 1 || mexeu || alturaDeAntes === undefined) return;
      depoisDeDesenhar(() => {
        if (montado && !mexeu) window.scrollTo(0, alturaDeAntes);
      });
    })().finally(() => depoisDeDesenhar(pararDeOuvir));

    const guardar = () => {
      if (!chave) return;
      const { ligado: naLista, lotes: abertos } = vigente.current;
      gravar({ chave, lotes: naLista ? Math.max(abertos, aoMenos) : 1 });
    };
    window.addEventListener("pagehide", guardar);
    return () => {
      window.removeEventListener("pagehide", guardar);
      pararDeOuvir();
      guardar();
      montado = false;
    };
  }, [refazer]);
}
