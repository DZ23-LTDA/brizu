/** Cartões de notícia, iguais na página pública e no aplicativo do cliente. */
import { useEffect, useState, type ReactNode } from "react";
import { Card } from "@/components/ui/card";
import type { Noticia } from "@/lib/loja/noticias";

/** Imagem que não carrega some. Só entra depois da montagem: antes dela o erro passaria sem ninguém ouvir. */
function ImagemDaNoticia({ src, titulo }: { src: string; titulo: string }) {
  const [montada, setMontada] = useState(false);
  const [falhou, setFalhou] = useState(false);
  useEffect(() => setMontada(true), []);
  if (!montada || falhou) return null;
  return (
    <img
      src={src}
      alt={`Imagem de: ${titulo}`}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFalhou(true)}
      className="aspect-video w-full object-cover"
    />
  );
}

export function ListaDeNoticias<T extends Noticia>({
  noticias,
  rodape,
}: {
  noticias: readonly T[];
  rodape?: (noticia: T) => ReactNode;
}) {
  return (
    <ul className="grid items-start gap-3 sm:grid-cols-2">
      {noticias.map((n) => (
        <li key={n.id}>
          <Card className="overflow-hidden shadow-none">
            {n.imagem ? <ImagemDaNoticia key={n.imagem} src={n.imagem} titulo={n.titulo} /> : null}
            <div className="space-y-2 p-4 [overflow-wrap:anywhere]">
              <h3 className="titulo-cartao">{n.titulo}</h3>
              {n.texto ? (
                <p className="whitespace-pre-line text-sm leading-6 text-muted-foreground">
                  {n.texto}
                </p>
              ) : null}
              {rodape?.(n)}
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}
