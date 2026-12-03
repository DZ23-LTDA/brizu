/**
 * Validação de destino de redirect pós-autenticação.
 *
 * SEC-004: a checagem anterior (`startsWith("/") && !startsWith("//")`) deixava
 * passar `/\evil.com` — o navegador normaliza `\` para `/`, então o valor vira uma
 * URL protocol-relative e o usuário recém-autenticado era ejetado para um domínio
 * externo (open redirect / phishing de sessão).
 *
 * Regra: só aceitamos caminho interno absoluto, sem host, sem esquema, sem barra
 * invertida e sem caracteres de controle.
 */
export function sanitizeInternalRedirect(value: string | null | undefined): string | null {
  if (!value) return null;

  let candidate = value.trim();
  if (candidate.length === 0 || candidate.length > 2048) return null;

  // Decodifica uma vez para pegar tentativas como %2F%2Fevil.com e %5Cevil.com.
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    return null;
  }

  // Caracteres de controle (inclui \n, \r, \t e NUL) nunca são válidos.
  // Feito por code point em vez de regex: a regra `no-control-regex` existe
  // justamente para pegar esse intervalo escrito por acidente, e desligá-la
  // aqui esconderia o dia em que ele aparecesse por acidente de verdade.
  for (let i = 0; i < candidate.length; i += 1) {
    const code = candidate.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return null;
  }

  // Precisa ser caminho absoluto interno.
  if (!candidate.startsWith("/")) return null;

  // Bloqueia protocol-relative (`//host`) e a variante com barra invertida (`/\host`).
  if (candidate.startsWith("//")) return null;

  // Nenhuma barra invertida em lugar algum: o navegador a normaliza para `/`.
  if (candidate.includes("\\")) return null;

  // Nada que pareça esquema (`javascript:`, `data:`, `https:`…).
  if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) return null;

  // Última barreira: resolvido contra uma origem sintética, precisa continuar nela.
  try {
    const base = "https://dz23.internal";
    const resolved = new URL(candidate, base);
    if (resolved.origin !== base) return null;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return null;
  }
}
