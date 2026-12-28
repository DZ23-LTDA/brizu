/**
 * Acesso do profissional ao painel (conta ligada à ficha dele). Regras puras: o estado que a ficha mostra, o
 * limite de reenvio e quando revogar também remove o membro da loja.
 */
import { AVISO_ESTABELECIMENTO_SUSPENSO } from "@/lib/loja/loja-somente-leitura";

/** Reenvio cujo e-mail não saiu: a pessoa não perdeu o convite que já tinha. */
export const AVISO_CONVITE_ANTERIOR_VALE =
  "O e-mail não saiu. O convite enviado antes continua valendo.";

/**
 * Mensagens que o servidor de acesso lança e que a tela pode mostrar como estão (frases já escritas para a
 * pessoa). Qualquer outro texto de erro NUNCA vai cru para a tela. Um teste confere que toda mensagem lançada
 * em acesso-do-profissional.functions.ts está nesta lista.
 */
export const MENSAGENS_DO_ACESSO: readonly string[] = [
  "O acesso desta ficha mudou enquanto você revogava. Atualize e confira.",
  "Não foi possível ler o acesso do profissional.",
  "Não foi possível conferir a permissão.",
  "Não foi possível ler o profissional.",
  "Profissional não encontrado nesta empresa.",
  "Informe um e-mail válido.",
  "Reative o profissional antes de convidar.",
  "Este profissional já tem um acesso. Revogue antes de trocar.",
  "Não é possível ligar a sua própria conta a um profissional.",
  "Não foi possível enviar o convite.",
  AVISO_CONVITE_ANTERIOR_VALE,
  AVISO_ESTABELECIMENTO_SUSPENSO,
  "Esta conta já está ligada a outro profissional desta empresa.",
  "Este profissional não tem convite para reenviar.",
  "Este convite já foi aceito.",
  "Não foi possível revogar o acesso.",
  "Não foi possível revogar o acesso. Nada mudou. Tente de novo.",
  "Não foi possível cancelar o convite.",
  "Muitos convites em pouco tempo. Tente de novo mais tarde.",
];

export type EstadoDoAcesso = "sem-acesso" | "convite-enviado" | "convite-vencido" | "com-acesso";

export const ROTULO_DO_ESTADO: Record<EstadoDoAcesso, string> = {
  "sem-acesso": "Sem acesso ao painel",
  "convite-enviado": "Convite enviado, aguardando a pessoa aceitar",
  "convite-vencido": "Convite vencido sem resposta",
  "com-acesso": "Com acesso ao painel",
};

/** Conta ligada à ficha = a pessoa aceitou. Sem conta, vale o convite pendente, se houver. */
export function estadoDoAcesso(
  a: { userId: string | null; conviteExpiraEm: string | null },
  agora: number,
): EstadoDoAcesso {
  if (a.userId) return "com-acesso";
  if (!a.conviteExpiraEm) return "sem-acesso";
  return Date.parse(a.conviteExpiraEm) > agora ? "convite-enviado" : "convite-vencido";
}

export const LIMITE_DE_REENVIO_MS = 60_000;

/** Reenviar: no máximo um por minuto por profissional. Devolve os segundos que faltam (0 = pode). */
export function segundosParaReenviar(ultimoEnvioEm: number | undefined, agora: number): number {
  if (ultimoEnvioEm === undefined) return 0;
  const falta = LIMITE_DE_REENVIO_MS - (agora - ultimoEnvioEm);
  return falta > 0 ? Math.ceil(falta / 1000) : 0;
}

/** E-mail do convite: minúsculo, sem espaços; null se não parece e-mail. */
export function normalizarEmailDoConvite(bruto: string): string | null {
  const e = bruto.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}
