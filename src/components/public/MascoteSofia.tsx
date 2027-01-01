import type { Pose } from "@/lib/ui/mascote-estados";

const IMAGEM = "/sofia/parada.webp";

type Props = {
  pose: Pose;
  /** O clipe da pose tocou até o fim. */
  aoTerminar: () => void;
  /** O clipe da pose não carregou ou não tocou. */
  aoFalhar: () => void;
};

/**
 * Desenho da mascote do botão de suporte. É decorativa (o nome do botão diz o destino) e nunca
 * depende do vídeo: fora de um clipe, e sempre que ele falha, a imagem parada está lá. Quem
 * decide a pose é `usePoseDaMascote`.
 */
export function MascoteSofia({ pose, aoTerminar, aoFalhar }: Props) {
  const classes = "h-full w-full object-contain drop-shadow-lg";
  return pose === "parada" ? (
    <img src={IMAGEM} alt="" width={240} height={320} className={classes} />
  ) : (
    <video
      key={pose}
      src={`/sofia/${pose}.webm`}
      poster={IMAGEM}
      className={classes}
      aria-hidden="true"
      autoPlay
      muted
      playsInline
      onEnded={aoTerminar}
      onError={aoFalhar}
    />
  );
}
