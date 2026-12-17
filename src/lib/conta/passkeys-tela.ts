/**
 * Textos e formatos do cartão de passkeys (R111). Puro, sem React: testado em
 * tests/unit/passkeys-tela.test.ts.
 */

/** Nome sugerido para a passkey deste aparelho, a partir do navegador. */
export function nomeSugeridoDoAparelho(userAgent: string): string {
  const ua = userAgent.toLowerCase();
  if (ua.includes("iphone")) return "iPhone";
  if (ua.includes("ipad")) return "iPad";
  if (ua.includes("android")) return "Celular Android";
  if (ua.includes("macintosh") || ua.includes("mac os")) return "Mac";
  if (ua.includes("windows")) return "Computador Windows";
  if (ua.includes("cros")) return "Chromebook";
  if (ua.includes("linux")) return "Computador Linux";
  return "Meu aparelho";
}

/** "joana.silva@gmail.com" -> "jo***@gmail.com" (o domínio fica: ajuda a reconhecer). */
export function mascararEmail(email: string): string {
  const arroba = email.lastIndexOf("@");
  if (arroba <= 0) return "seu e-mail";
  const nome = email.slice(0, arroba);
  const visivel = nome.length <= 2 ? nome.slice(0, 1) : nome.slice(0, 2);
  return `${visivel}***${email.slice(arroba)}`;
}

const FORMATO = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Data e hora curtas em pt-BR, no fuso do aparelho; texto vazio se inválida. */
export function dataCurta(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : FORMATO.format(d);
}

/** Texto do aviso de remoção. A última passkey avisa como entrar depois (sem bloquear). */
export function avisoDeRemocao(ehAUltima: boolean, email: string | null): string {
  if (!ehAUltima) {
    return "Depois de remover, este aparelho não entra mais na sua conta com a passkey.";
  }
  const como = email
    ? `com o código ou o link enviado para ${mascararEmail(email)}`
    : "com o código enviado para o seu e-mail ou telefone";
  return `Esta é sua última passkey. Depois de remover, você continua entrando ${como}.`;
}

/**
 * Erro do navegador ao cadastrar (cancelou, aparelho já cadastrado, etc.). O
 * código do e-mail já foi gasto na conferência: quando tentar de novo faz
 * sentido, a mensagem pede um código novo; quando não resolve (aparelho já
 * cadastrado, endereço sem permissão), não pede.
 */
export function mensagemDoErroDoNavegador(erro: unknown): string {
  const nome = (erro as { name?: unknown })?.name;
  const novoCodigo = ' Peça um código novo em "Reenviar código".';
  if (nome === "NotAllowedError" || nome === "AbortError") {
    return `Cadastro cancelado. Quando quiser, tente de novo.${novoCodigo}`;
  }
  if (nome === "InvalidStateError") return "Este aparelho já tem uma passkey na sua conta.";
  if (nome === "SecurityError") return "Este endereço não permite cadastrar passkey.";
  return `Não conseguimos cadastrar a passkey agora. Tente de novo.${novoCodigo}`;
}
