/**
 * Saudação do painel (PH-08): o primeiro nome do perfil e, sem nome, "Olá!".
 * Nunca o começo do e-mail: um nome que parece e-mail conta como sem nome.
 */
export function primeiroNome(nome: string | null | undefined): string | null {
  const limpo = (nome ?? "").trim();
  if (!limpo || limpo.includes("@")) return null;
  return limpo.split(/\s+/)[0] ?? null;
}

export function saudacao(nome: string | null | undefined): string {
  const primeiro = primeiroNome(nome);
  return primeiro ? `Olá, ${primeiro}.` : "Olá!";
}
