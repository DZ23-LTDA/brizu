import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";
// Loja com plano vencido fica em modo leitura (public.dz23_can_write). As funções do
// banco que mudam status e registram chegada recusam com LOJA_SOMENTE_LEITURA
// (migração 20261124001920); o servidor devolve isso à tela como READ_ONLY.
// Mesmo texto em toda a área da loja (decisão do orquestrador, 2026-12-15).
export const MENSAGEM_LOJA_SOMENTE_LEITURA = AVISO_CONTA_SO_LEITURA;

// Cliente com chegada registrada (check-in) não vira falta nem volta a pendente: o banco
// recusa JA_CHEGOU (mesma migração) e o servidor devolve ARRIVED.
export const MENSAGEM_CLIENTE_JA_CHEGOU =
  "O cliente já chegou: este atendimento não pode virar falta nem voltar a pendente. Conclua ou cancele.";

/** Fechar comanda, recusado em estabelecimento suspenso ou bloqueado pela plataforma (20261124003458). */
export const MOTIVO_SUSPENSO_NAO_FECHA_COMANDA =
  "O estabelecimento está suspenso, e a comanda não pode ser fechada agora.";
export const AVISO_SUSPENSO_NAO_FECHA_COMANDA = `${MOTIVO_SUSPENSO_NAO_FECHA_COMANDA} Ela continua aberta, com os mesmos itens. Fale com o Brizu.`;

/** Suspenso pela plataforma (20261124003333): o título do aviso do painel e a recusa de convidar para a equipe. */
export const AVISO_ESTABELECIMENTO_SUSPENSO = "Este estabelecimento está suspenso pelo Brizu";

export const MENSAGEM_PROFISSIONAL_AUSENTE =
  "Este profissional está ausente. A falta não pode ser marcada.";

export const MENSAGEM_SO_A_DONA_CANCELA = "Só a dona ou a sócia pode cancelar com devolução.";
