/**
 * Fontes de imagem por formato (AVIF → WebP → fallback).
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-12-15): não presuma igualdade; ao copiar
 * para lá, compare antes.
 *
 * Vivia dentro de `default-images.ts`, junto das constantes de placeholder de
 * barbearia. Isso obrigava qualquer produto que quisesse `<ResponsiveImage>` a
 * carregar também caminhos como `/defaults/barbershop-logo.png` — arquivos que
 * só existem no repositório do Barber e que, no Beleza, seriam 404 apontando
 * para a arte do produto errado. Aqui fica só a parte genérica.
 */

export type PictureSources = {
  avif?: string;
  webp?: string;
  fallback: string;
};

/**
 * Bases para as quais existem variantes AVIF + WebP versionadas em /public.
 * Cada produto registra as suas; o que não estiver aqui é servido como veio.
 */
const KNOWN_OPTIMIZED_BASES: string[] = [
  "/defaults/barbershop-logo",
  "/defaults/barbershop-banner",
  "/defaults/barber-avatar",
  "/defaults/customer-avatar",
  "/defaults/blog-cover",
];

/**
 * Para um asset otimizado conhecido, devolve os 3 formatos. Para URL externa
 * (Storage, CDN do lojista), devolve só o fallback — a otimização é do upstream.
 */
export function getPictureSources(url: string): PictureSources {
  for (const base of KNOWN_OPTIMIZED_BASES) {
    if (url === `${base}.png` || url === `${base}.jpg`) {
      return { avif: `${base}.avif`, webp: `${base}.webp`, fallback: url };
    }
  }
  return { fallback: url };
}
