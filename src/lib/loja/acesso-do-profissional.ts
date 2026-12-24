/**
 * Acesso do profissional ao painel (conta ligada à ficha dele). Regras puras: o estado que a ficha mostra, o
 * limite de reenvio e quando revogar também remove o membro da loja.
 */

/**
 * Mensagens que o servidor de acesso lança e que a tela pode mostrar como estão (frases já escritas para a
 * pessoa). Qualquer outro texto de erro NUNCA vai cru para a tela. Um teste confere que toda mensagem lançada
 * em acesso-do-profissional.functions.ts está nesta lista.
 */
export const MENSAGENS_DO_ACESSO: readonly string[] = [
  "Não foi possível concluir com segurança. Confira o acesso deste profissional e avise o suporte.",
  "Não foi possível ler o acesso do profissional.",
  "Não foi possível conferir a permissão.",
  "Não foi possível ler o profissional.",
  "Profissional não encontrado nesta empresa.",
  "Não foi possível conferir a conta.",
  "Informe um e-mail válido.",
  "Reative o profissional antes de convidar.",
  "Este profissional já tem um acesso. Revogue antes de trocar.",
  "Não é possível ligar a sua própria conta a um profissional.",
  "Não foi possível enviar o convite.",
  "Esta conta já está ligada a outro profissional desta empresa.",
  "Não foi possível dar acesso à empresa.",
  "Não foi possível ligar a conta ao profissional.",
  "Este profissional não tem convite para reenviar.",
  "Este convite já foi aceito.",
  "Não foi possível revogar o acesso.",
  "Acesso solto, mas não foi possível remover da empresa.",
];

export type EstadoDoAcesso = "sem-acesso" | "convite-enviado" | "com-acesso";

export const ROTULO_DO_ESTADO: Record<EstadoDoAcesso, string> = {
  "sem-acesso": "Sem acesso ao painel",
  "convite-enviado": "Convite enviado, aguardando o primeiro acesso",
  "com-acesso": "Com acesso ao painel",
};

/**
 * O estado sai do vínculo e do primeiro acesso DEPOIS de a pessoa virar membro desta loja. Contar só o último
 * login da conta revelaria quem já tem conta no Brizu (a resposta tem de ser a mesma nos dois casos).
 */
export function estadoDoAcesso(a: {
  userId: string | null;
  membroDesde: string | null;
  ultimoLoginEm: string | null;
}): EstadoDoAcesso {
  if (!a.userId) return "sem-acesso";
  if (!a.membroDesde || !a.ultimoLoginEm) return "convite-enviado";
  return Date.parse(a.ultimoLoginEm) > Date.parse(a.membroDesde) ? "com-acesso" : "convite-enviado";
}

export const LIMITE_DE_REENVIO_MS = 60_000;

/** Reenviar: no máximo um por minuto por profissional. Devolve os segundos que faltam (0 = pode). */
export function segundosParaReenviar(ultimoEnvioEm: number | undefined, agora: number): number {
  if (ultimoEnvioEm === undefined) return 0;
  const falta = LIMITE_DE_REENVIO_MS - (agora - ultimoEnvioEm);
  return falta > 0 ? Math.ceil(falta / 1000) : 0;
}

/**
 * Revogar: solta o vínculo sempre; o membro só sai da loja se o papel dele era APENAS professional e nenhum outro
 * profissional da loja usa essa conta (quem também é admin ou recepção continua com o acesso que tem).
 */
export function revogarRemoveMembro(a: {
  papel: string | null;
  outrosProfissionaisDaConta: number;
}): boolean {
  return a.papel === "professional" && a.outrosProfissionaisDaConta === 0;
}

/** E-mail do convite: minúsculo, sem espaços; null se não parece e-mail. */
export function normalizarEmailDoConvite(bruto: string): string | null {
  const e = bruto.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}
