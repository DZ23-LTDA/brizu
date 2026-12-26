/**
 * Fotos do assistente "Configure sua loja": shop-assets/<loja>/assistente/.
 * A faxina (rota /api/public/hooks/faxina-fotos) só apaga caminhos neste
 * formato exato, mesmo que a lista do banco traga outra coisa.
 */
export function caminhoDoAssistente(nome: string): boolean {
  return /^[0-9a-f-]{36}\/assistente\/[a-z]+-[0-9a-f-]{36}\.[a-z0-9]+$/.test(nome);
}

/** O banco recusa, como logotipo ou capa, a foto enviada há mais de 12 horas. */
export function avisoDeFotoVencida(mensagem: string): string | null {
  return mensagem.includes("foto_do_assistente_expirada")
    ? "Essa foto foi enviada há muito tempo. Envie a foto de novo, por favor."
    : null;
}

/**
 * Extensão do arquivo SEMPRE derivada do tipo da imagem e em minúsculas
 * (nunca do nome original: "FOTO.JPG" viraria ".JPG" e a faxina, que só
 * aceita minúsculas, nunca apagaria). Tipo desconhecido: "webp".
 */
export function extensaoDaFoto(mime: string): string {
  const tipos: Record<string, string> = {
    "image/webp": "webp",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/avif": "avif",
  };
  return tipos[mime.toLowerCase()] ?? "webp";
}
