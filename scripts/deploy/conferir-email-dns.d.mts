/** Tipos de scripts/deploy/conferir-email-dns.mjs (roteiro de deploy, etapa 0.6d). */

/** O domínio do remetente, ou `null` se o texto não traz um endereço. */
export function dominioDoRemetente(remetente: string | undefined): string | null;

/** Os problemas de SPF, DKIM e DMARC; `ler` devolve os textos TXT de um nome. */
export function problemasDoDns(
  dominio: string,
  ler: (nome: string) => Promise<string[]>,
): Promise<string[]>;
