import { useCallback, useEffect, useRef, useState } from "react";
import {
  AUSENCIA_QUE_MERECE_ACENO_MS,
  proximaPose,
  type EventoDaMascote,
  type Pose,
} from "@/lib/ui/mascote-estados";
import { quandoOcioso } from "@/lib/ui/quando-ocioso";

/**
 * O vídeo só serve onde o navegador toca WebM com transparência: o Safari (e todo navegador do
 * iPhone) decodifica o arquivo mas desenha um fundo preto.
 */
function podeAnimar(): boolean {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  const conexao = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  if (conexao?.saveData || /2g/.test(conexao?.effectiveType ?? "")) return false;
  const agente = navigator.userAgent;
  const iOS =
    /iPad|iPhone|iPod/.test(agente) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (iOS || /^((?!chrome|chromium|android|edg|firefox).)*safari/i.test(agente)) return false;
  return Boolean(document.createElement("video").canPlayType('video/webm; codecs="vp9"'));
}

/**
 * Pose atual da mascote e o que a faz mudar.
 *
 * Nenhum clipe entra no carregamento da página: os eventos automáticos (aparecer, voltar à aba)
 * só valem depois do `load` com o navegador ocioso; o da pessoa (`chegou`) vale na hora. Onde
 * não se pode animar (movimento reduzido, economia de dados, Safari), a pose é sempre "parada".
 */
export function usePoseDaMascote() {
  const [pose, setPose] = useState<Pose>("parada");
  const pode = useRef(false);
  /** Clipes que falharam não são pedidos de novo. */
  const falhos = useRef(new Set<Pose>());

  const enviar = useCallback((evento: EventoDaMascote) => {
    if (!pode.current) return;
    setPose((atual) => {
      const proxima = proximaPose(atual, evento);
      return falhos.current.has(proxima) ? atual : proxima;
    });
  }, []);

  useEffect(() => {
    pode.current = podeAnimar();
    if (!pode.current) return;

    let ocioso = false;
    const desistirDoOcioso = quandoOcioso(() => {
      ocioso = true;
      if (!document.hidden) enviar("apareceu");
    });

    let saiuEm = 0;
    const aoMudarVisibilidade = () => {
      if (document.hidden) {
        saiuEm = Date.now();
        enviar("terminou");
      } else if (ocioso && saiuEm && Date.now() - saiuEm >= AUSENCIA_QUE_MERECE_ACENO_MS) {
        enviar("voltou");
      }
    };
    document.addEventListener("visibilitychange", aoMudarVisibilidade);
    return () => {
      desistirDoOcioso();
      document.removeEventListener("visibilitychange", aoMudarVisibilidade);
    };
  }, [enviar]);

  return {
    pose,
    /** A pessoa pôs o ponteiro ou o foco na mascote. */
    aoChegar: useCallback(() => enviar("chegou"), [enviar]),
    /** A pessoa abriu o cartão. */
    aoAbrir: useCallback(() => enviar("abriu"), [enviar]),
    /** A pessoa pôs o ponteiro ou o foco no link do WhatsApp. */
    aoIndicar: useCallback(() => enviar("indicou"), [enviar]),
    aoTerminar: useCallback(() => enviar("terminou"), [enviar]),
    aoFalhar: useCallback(() => {
      setPose((atual) => {
        falhos.current.add(atual);
        return "parada";
      });
    }, []),
  };
}
