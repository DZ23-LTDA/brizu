import { useEffect, useState } from "react";
import { quandoOcioso } from "@/lib/ui/quando-ocioso";

const IMAGEM = "/sofia/parada.webp";
const ACENO = "/sofia/acenando.webm";

/**
 * O vídeo só serve onde o navegador toca WebM com transparência: o Safari (e todo navegador do
 * iPhone) decodifica o arquivo mas desenha um fundo preto.
 */
function podeAcenar(): boolean {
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
 * Mascote do botão de suporte: acena uma vez e fica parada. É decorativa (o nome do botão diz o
 * destino) e nunca depende do vídeo: sem ele, a imagem parada está lá.
 *
 * O vídeo nunca entra no carregamento da página: só é pedido depois do `load` com o navegador
 * ocioso, ou antes disso se a pessoa chegar à mascote (`despertar`).
 */
export function MascoteSofia({ despertar = false }: { despertar?: boolean }) {
  const [pode, setPode] = useState(false);
  const [ocioso, setOcioso] = useState(false);
  const [acenou, setAcenou] = useState(false);
  useEffect(() => {
    if (!podeAcenar()) return;
    setPode(true);
    return quandoOcioso(() => setOcioso(true));
  }, []);

  const classes = "h-full w-full object-contain drop-shadow-lg";
  return pode && (ocioso || despertar) && !acenou ? (
    <video
      src={ACENO}
      poster={IMAGEM}
      className={classes}
      aria-hidden="true"
      autoPlay
      muted
      playsInline
      onEnded={() => setAcenou(true)}
      onError={() => setAcenou(true)}
    />
  ) : (
    <img src={IMAGEM} alt="" width={240} height={320} className={classes} />
  );
}
