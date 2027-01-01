import { blocosDosTermos } from "@/lib/conteudo/termos";

/** O mesmo desenho na página pública e na conferência de quem publica. */
export function TextoDosTermos({ texto }: { texto: string }) {
  return blocosDosTermos(texto).map((b, i) =>
    b.titulo ? <h2 key={i}>{b.texto}</h2> : <p key={i}>{b.texto}</p>,
  );
}
