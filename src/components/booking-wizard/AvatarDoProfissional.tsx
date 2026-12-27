import { useState } from "react";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { Professional } from "@/integrations/supabase/types-helpers";
import { fotoDaGestao } from "@/lib/conteudo/default-images";

/** "Ana Maria Souza" vira "AS"; um nome só vira uma letra. */
function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  const letras = [partes[0], partes.length > 1 ? partes[partes.length - 1] : undefined]
    .map((p) => (p ? Array.from(p)[0] : ""))
    .join("");
  return letras.toLocaleUpperCase("pt-BR");
}

const CIRCULO = "h-14 w-14 shrink-0 rounded-full ring-2 ring-accent dark:ring-primary";

/** Foto redonda de 56 px; sem foto, ou com foto que não carrega, as iniciais. */
export function AvatarDoProfissional({
  profissional,
  fotos,
}: {
  profissional: Professional;
  fotos: Record<string, string> | null;
}) {
  const url = fotos ? (fotos[profissional.id] ?? fotoDaGestao(profissional.photo_url)) : null;
  const [quebrada, setQuebrada] = useState<string | null>(null);
  if (url && url !== quebrada) {
    return (
      <div className={`${CIRCULO} overflow-hidden bg-muted`}>
        <ResponsiveImage
          src={url}
          alt={profissional.name}
          width={56}
          height={56}
          onError={() => setQuebrada(url)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }
  return (
    <div
      aria-hidden="true"
      data-testid="monograma"
      className={`${CIRCULO} flex items-center justify-center bg-primary/10 text-base font-semibold text-primary`}
    >
      {iniciais(profissional.name)}
    </div>
  );
}
