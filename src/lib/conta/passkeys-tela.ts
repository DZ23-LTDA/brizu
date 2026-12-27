/**
 * Textos e formatos do cartão de passkeys (R111). Puro, sem React: testado em
 * tests/unit/passkeys-tela.test.ts.
 */

/** Nome sugerido para a chave deste aparelho, a partir do navegador. */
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

/** Onde a chave está, pelo jeito que o navegador disse que fala com ela. */
export function tipoDaChave(transportes: string[]): string {
  if (transportes.includes("internal")) return "Neste tipo de aparelho";
  if (transportes.includes("hybrid") || transportes.includes("cable")) return "No celular";
  if (transportes.some((t) => ["usb", "nfc", "ble", "smart-card"].includes(t)))
    return "Chave física";
  return "Tipo não informado";
}

/** Texto do aviso de remoção. A última avisa como entrar depois; a que é a única porta o banco não deixa sair. */
export function avisoDeRemocao(ehAUltima: boolean, email: string | null): string {
  if (!ehAUltima) {
    return "Depois de remover, ela não entra mais na sua conta.";
  }
  const como = email ? `, como a senha com ${mascararEmail(email)}` : "";
  return `Esta é sua última chave de acesso. Para remover, você precisa de outro jeito de entrar${como}.`;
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
  if (nome === "InvalidStateError") return "Este aparelho já tem uma chave de acesso na sua conta.";
  if (nome === "SecurityError") return "Este endereço não permite criar chave de acesso.";
  return `Não conseguimos criar a chave de acesso agora. Tente de novo.${novoCodigo}`;
}
