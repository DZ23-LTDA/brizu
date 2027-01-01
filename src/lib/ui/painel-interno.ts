/**
 * Painéis internos (dona, equipe, plataforma): quem está lá dentro já é cliente do Brizu e tem o
 * suporte no próprio painel; o botão do WhatsApp ali só cobre conteúdo. Decisão da dona.
 */
const PREFIXOS_DO_PAINEL = [
  "/_authenticated/admin",
  "/_authenticated/professional",
  "/_authenticated/platform",
] as const;

export function emPainelInterno(rotas: readonly string[]): boolean {
  return rotas.some((id) =>
    PREFIXOS_DO_PAINEL.some((prefixo) => id === prefixo || id.startsWith(`${prefixo}/`)),
  );
}
