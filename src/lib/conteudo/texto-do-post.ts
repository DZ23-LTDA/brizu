export function minutosDeLeitura(markdown: string): number {
  const palavras = markdown.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(palavras / 220));
}

/** Os códigos de private.dz23_blog_quality_failures, no que a pessoa precisa fazer. */
const O_QUE_FAZER: Record<string, string> = {
  title_missing_or_short: "título com 10 letras ou mais",
  slug_invalid: "endereço do artigo só com letras minúsculas, números e hífens",
  excerpt_missing_or_short: "resumo com 30 letras ou mais",
  body_too_short: "texto com 400 letras ou mais",
  category_missing: "escolher a categoria",
  BLOG_IMAGE_PROVIDER_REQUIRED: "enviar a capa",
  placeholder_detected: "tirar o texto de exemplo ou pendente",
  unsafe_claim_detected: "tirar promessa de cura ou de resultado garantido",
  seo_title_missing: "título que aparece no Google",
  meta_description_missing: "descrição que aparece no Google",
  duplicate_similar_title: "um título diferente do de outro artigo",
};

const lista = (falhas: readonly string[]) => falhas.map((f) => O_QUE_FAZER[f] ?? f).join("; ");

export function oQueFaltaParaPublicar(falhas: readonly string[]): string {
  return `O artigo foi salvo, mas não publicado. Falta: ${lista(falhas)}.`;
}

export function oQueFaltaNoPublicado(falhas: readonly string[]): string {
  return `O artigo está no ar e não pode ficar incompleto. Nada foi salvo. Falta: ${lista(falhas)}.`;
}

/** O motivo gravado em failure_reason ("quality_gate:a;b"), no que a pessoa precisa fazer. */
export function motivoDaFalha(motivo: string | null | undefined): string | null {
  const falhas = /^quality_gate:(.+)$/.exec(motivo ?? "")?.[1];
  return falhas ? `Para publicar, falta: ${lista(falhas.split(/[;,]/))}.` : null;
}

type Rascunho = {
  title: string;
  slug: string;
  excerpt: string | null;
  content_md: string;
  category_id: string | null;
  temCapa: boolean;
  seo_title: string | null;
  seo_description: string | null;
};

/**
 * O que a tela já pode avisar antes de alguém clicar em publicar. Quem decide é o banco
 * (private.dz23_blog_quality_failures), que ainda olha texto de exemplo, promessas e título repetido.
 */
export function avisoDoQueFalta(a: Rascunho): string | null {
  const curto = (texto: string | null, minimo: number) => (texto ?? "").trim().length < minimo;
  const falhas = [
    curto(a.title, 10) && "title_missing_or_short",
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(a.slug) && "slug_invalid",
    curto(a.excerpt, 30) && "excerpt_missing_or_short",
    curto(a.content_md, 400) && "body_too_short",
    !a.category_id && "category_missing",
    !a.temCapa && "BLOG_IMAGE_PROVIDER_REQUIRED",
    curto(a.seo_title, 10) && "seo_title_missing",
    curto(a.seo_description, 50) && "meta_description_missing",
  ].filter((f): f is string => Boolean(f));
  return falhas.length > 0 ? `Para publicar, falta: ${lista(falhas)}.` : null;
}
