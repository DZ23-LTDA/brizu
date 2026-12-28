/** Alguém pediu para entrar sem o aplicativo autenticador, e a espera corre (20261124003538). */
export const RECUSA_POR_SAIDA = "saida_do_fator_em_andamento";
export const AVISO_SAIDA_EM_ANDAMENTO =
  "Por segurança, isto está travado: há um pedido para entrar nesta conta sem o aplicativo autenticador. Se não foi você, cancele no aviso do alto da tela. Depois disso, troque a senha.";

/** A recusa do banco (20261124003445), para a tela: diz o motivo e o que a pessoa pode fazer. */
export const RECUSA_POR_RESGATE = "resgate_em_andamento";
export const AVISO_RESGATE_EM_ANDAMENTO =
  "Por segurança, isto está travado: há uma recuperação de conta em andamento, ou terminada há menos de 72 horas. Se ninguém pediu, a dona cancela no aviso do topo da tela ou fala com o Brizu.";
