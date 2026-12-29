/*
 * As imagens de um artigo do blog: capa, imagem de compartilhamento e as do texto. Só as do site ou do nosso Storage.
 * O texto é lido pelo mesmo ReactMarkdown da página pública, para as duas pontas enxergarem as mesmas imagens.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { imagemDaCasa } from "@/lib/media/imagem-da-casa";

export function imagensDoTexto(markdown: string): string[] {
  const enderecos: string[] = [];
  renderToStaticMarkup(
    createElement(ReactMarkdown, {
      components: {
        img: ({ src }) => {
          if (typeof src === "string" && src) enderecos.push(src);
          return null;
        },
      },
      children: markdown,
    }),
  );
  return enderecos;
}

export type ImagensDoPost = {
  cover_url?: string | null;
  og_image_url?: string | null;
  content_md?: string | null;
};

/**
 * Alguma imagem de fora que este pedido está ACRESCENTANDO? A que já estava gravada fica: artigo antigo continua podendo
 * ter o resto editado.
 */
export function temImagemDeForaNova(novo: ImagensDoPost, gravado?: ImagensDoPost | null): boolean {
  const antigas = new Set<string>([
    ...(gravado?.cover_url ? [gravado.cover_url] : []),
    ...(gravado?.og_image_url ? [gravado.og_image_url] : []),
    ...imagensDoTexto(gravado?.content_md ?? ""),
  ]);
  return [
    ...(novo.cover_url ? [novo.cover_url] : []),
    ...(novo.og_image_url ? [novo.og_image_url] : []),
    ...imagensDoTexto(novo.content_md ?? ""),
  ].some((endereco) => !antigas.has(endereco) && !imagemDaCasa(endereco));
}

export const IMAGEM_DE_FORA =
  "Use só imagens enviadas por aqui: endereço de outro site não aparece para quem visita.";
